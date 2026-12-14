//! Finding, checking and preparing the Python that runs the engine.
//!
//! The engine is a real Python pipeline, so the shell has to answer one
//! question before it can start it: *which* Python? Bundling a runtime means
//! shipping GDAL and Python forever; using the user's own means accepting a
//! machine where `python` is a Windows Store stub, a 32-bit build, or an
//! ArcGIS install with a 2019 GDAL. Neither is safe to guess at.
//!
//! So the shell discovers candidates, asks each one directly (a real import
//! probe, never `--version`), and reports what it found. A candidate that
//! imports the stack is used; one that is missing packages is a *setup state*
//! the Sandbox can act on, not an error dialog. The choice is persisted in the
//! app config dir so the next start skips the search.
//!
//! Nothing here requires system GDAL: `rasterio` and `pyproj` wheels carry
//! GDAL and PROJ inside them, which is why the probe asks those two packages
//! for their versions instead of looking for a `gdalinfo` binary.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

/// The modules the engine cannot start without, in the order they matter.
/// `PIL` is the import name of Pillow; the rest match their distribution names.
pub const REQUIRED_MODULES: [&str; 10] = [
    "numpy",
    "scipy",
    "skimage",
    "rasterio",
    "pyproj",
    "matplotlib",
    "owslib",
    "pmtiles",
    "fastapi",
    "uvicorn",
];

/// Older interpreters miss the wheel tags for this stack; newer ones have no
/// wheels at all and would fall back to a source build that needs GDAL headers.
pub const MIN_PYTHON: (u32, u32) = (3, 11);
pub const MAX_PYTHON: (u32, u32) = (3, 15);

/// How long a candidate gets to import the stack before it is written off.
const PROBE_TIMEOUT: Duration = Duration::from_secs(25);
/// Installs download ~150 MB of wheels on a cold cache.
const INSTALL_TIMEOUT: Duration = Duration::from_secs(900);

/// One interpreter, as it answered the probe.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PythonReport {
    /// The executable that was run.
    pub program: String,
    /// Arguments that select the interpreter when `program` is a launcher
    /// (`py -3.12`). Empty for a plain interpreter path.
    pub args: Vec<String>,
    /// `3.14.5`, or empty when the probe could not run at all.
    pub version: String,
    pub major: u32,
    pub minor: u32,
    /// 64 or 32 — 32-bit cannot load the raster wheels.
    pub bits: u32,
    /// True when every required module imported.
    pub ok: bool,
    /// Modules Python could not import, in `REQUIRED_MODULES` order.
    pub missing: Vec<String>,
    /// GDAL bundled inside rasterio, for the readout.
    pub gdal: Option<String>,
    /// PROJ bundled inside pyproj.
    pub proj: Option<String>,
    /// True for a virtual environment (managed or the developer's).
    pub in_venv: bool,
    /// Why the probe failed to run: not found, timed out, not Python at all.
    pub error: Option<String>,
}

impl PythonReport {
    /// The single sentence the UI shows under an interpreter.
    pub fn summary(&self) -> String {
        if let Some(error) = &self.error {
            return error.clone();
        }
        if !self.missing.is_empty() {
            return format!("missing {}", self.missing.join(", "));
        }
        match (&self.gdal, &self.proj) {
            (Some(gdal), Some(proj)) => format!("GDAL {gdal} · PROJ {proj}"),
            _ => "ready".to_string(),
        }
    }
}

/// The persisted choice: how to run the interpreter the operator picked.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct PythonChoice {
    pub program: String,
    #[serde(default)]
    pub args: Vec<String>,
}

#[derive(Serialize)]
pub struct PrepareResult {
    pub ok: bool,
    pub log: String,
    /// The interpreter to use afterwards, when one was produced.
    pub python: Option<String>,
    /// The same interpreter in the shell's `{program, args}` shape.
    pub choice: Option<PythonChoice>,
}

fn config_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|dir| dir.join("engine.json"))
}

/// The interpreter the operator chose last time, if it is still recorded.
pub fn saved_choice(app: &AppHandle) -> Option<PythonChoice> {
    let path = config_path(app)?;
    let raw = std::fs::read_to_string(path).ok()?;
    #[derive(Deserialize)]
    struct File {
        python: Option<PythonChoice>,
    }
    let parsed: File = serde_json::from_str(&raw).ok()?;
    parsed.python.filter(|choice| !choice.program.is_empty())
}

pub fn save_choice(app: &AppHandle, choice: &PythonChoice) -> Result<(), String> {
    let path = config_path(app).ok_or("no app config directory")?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let payload = serde_json::json!({ "python": choice });
    let text = serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())?;
    std::fs::write(path, text).map_err(|e| e.to_string())
}

/// Where the shell keeps a Python it manages itself.
pub fn managed_env_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| e.to_string())?
        .join("engine-venv");
    Ok(dir)
}

fn managed_python(app: &AppHandle) -> Option<PathBuf> {
    let dir = managed_env_dir(app).ok()?;
    let python = if cfg!(windows) {
        dir.join("Scripts").join("python.exe")
    } else {
        dir.join("bin").join("python")
    };
    python.exists().then_some(python)
}

/// The probe: one isolated interpreter run that imports the stack and reports.
///
/// `-I` keeps the operator's `PYTHONPATH`, user site-packages and `*.pth` files
/// out of the answer, so what comes back is what the engine would actually get.
fn probe(program: &str, args: &[String]) -> PythonReport {
    let modules = REQUIRED_MODULES
        .iter()
        .map(|name| format!("\"{name}\""))
        .collect::<Vec<_>>()
        .join(",");
    let script = format!(
        "import sys, json\n\
         out = {{\"major\": sys.version_info[0], \"minor\": sys.version_info[1], \"micro\": sys.version_info[2],\
         \"bits\": 64 if sys.maxsize > 2**32 else 32, \"in_venv\": sys.prefix != sys.base_prefix,\
         \"missing\": [], \"gdal\": None, \"proj\": None}}\n\
         for name in [{modules}]:\n\
         \x20   try:\n\
         \x20       __import__(name)\n\
         \x20   except Exception:\n\
         \x20       out[\"missing\"].append(name)\n\
         try:\n\
         \x20   import rasterio\n\
         \x20   out[\"gdal\"] = rasterio.__gdal_version__\n\
         except Exception:\n\
         \x20   pass\n\
         try:\n\
         \x20   import pyproj\n\
         \x20   out[\"proj\"] = pyproj.proj_version_str\n\
         except Exception:\n\
         \x20   pass\n\
         print(json.dumps(out))\n"
    );

    let mut command = Command::new(program);
    command
        .args(args)
        .arg("-I")
        .arg("-c")
        .arg(script)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // No console flash next to the app's own window.
        command.creation_flags(0x0800_0000);
    }

    let base = PythonReport {
        program: program.to_string(),
        args: args.to_vec(),
        version: String::new(),
        major: 0,
        minor: 0,
        bits: 0,
        ok: false,
        missing: REQUIRED_MODULES
            .iter()
            .map(|name| name.to_string())
            .collect(),
        gdal: None,
        proj: None,
        in_venv: false,
        error: None,
    };

    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => {
            return PythonReport {
                error: Some(format!("could not run: {error}")),
                ..base
            }
        }
    };

    // Poll rather than block: a Store alias can hang, and a promise to the UI
    // must not wait on it forever.
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => {
                if started.elapsed() > PROBE_TIMEOUT {
                    let _ = child.kill();
                    return PythonReport {
                        error: Some(format!("no answer in {}s", PROBE_TIMEOUT.as_secs())),
                        ..base
                    };
                }
                std::thread::sleep(Duration::from_millis(60));
            }
            Err(error) => {
                return PythonReport {
                    error: Some(error.to_string()),
                    ..base
                }
            }
        }
    }

    let mut stdout = String::new();
    if let Some(mut pipe) = child.stdout.take() {
        let _ = pipe.read_to_string(&mut stdout);
    }
    let mut stderr = String::new();
    if let Some(mut pipe) = child.stderr.take() {
        let _ = pipe.read_to_string(&mut stderr);
    }

    #[derive(Deserialize)]
    struct Raw {
        major: u32,
        minor: u32,
        micro: u32,
        bits: u32,
        in_venv: bool,
        missing: Vec<String>,
        gdal: Option<String>,
        proj: Option<String>,
    }

    let line = stdout
        .lines()
        .rev()
        .find(|line| line.trim_start().starts_with('{'));
    let Some(line) = line else {
        // The Store stub prints nothing and exits 0; a non-Python prints usage.
        let detail = stderr
            .lines()
            .next()
            .unwrap_or("printed no result")
            .to_string();
        return PythonReport {
            error: Some(format!("not a working Python: {detail}")),
            ..base
        };
    };
    let raw: Raw = match serde_json::from_str(line) {
        Ok(raw) => raw,
        Err(error) => {
            return PythonReport {
                error: Some(format!("unreadable probe: {error}")),
                ..base
            }
        }
    };

    let supported = (raw.major, raw.minor) >= MIN_PYTHON && (raw.major, raw.minor) <= MAX_PYTHON;
    let mut missing = raw.missing;
    let mut error = None;
    if raw.bits != 64 {
        error = Some("32-bit Python cannot load the raster wheels".to_string());
    } else if !supported {
        error = Some(format!(
            "Python {}.{} is outside {}.{}-{}.{} — no wheels for this stack",
            raw.major, raw.minor, MIN_PYTHON.0, MIN_PYTHON.1, MAX_PYTHON.0, MAX_PYTHON.1
        ));
    }
    if error.is_some() {
        missing = REQUIRED_MODULES
            .iter()
            .map(|name| name.to_string())
            .collect();
    }

    PythonReport {
        version: format!("{}.{}.{}", raw.major, raw.minor, raw.micro),
        major: raw.major,
        minor: raw.minor,
        bits: raw.bits,
        ok: missing.is_empty() && error.is_none(),
        missing,
        gdal: raw.gdal,
        proj: raw.proj,
        in_venv: raw.in_venv,
        error,
        ..base
    }
}

fn probe_choice(choice: &PythonChoice) -> PythonReport {
    probe(&choice.program, &choice.args)
}

/// Every interpreter worth asking, in the order a user would expect them:
/// the managed environment, the choice they made, the checkout's own venv,
/// the py launcher's newest Pythons, then whatever `python` means on PATH.
fn candidates(app: &AppHandle, engine: Option<&Path>) -> Vec<PythonChoice> {
    let mut out: Vec<PythonChoice> = Vec::new();
    let mut push = |program: PathBuf, args: Vec<String>| {
        let program = program.to_string_lossy().to_string();
        if !out.iter().any(|c| c.program == program && c.args == args) {
            out.push(PythonChoice { program, args });
        }
    };

    if let Some(python) = managed_python(app) {
        push(python, Vec::new());
    }
    if let Some(choice) = saved_choice(app) {
        push(PathBuf::from(choice.program), choice.args);
    }
    if let Some(engine) = engine {
        let checkout = if cfg!(windows) {
            engine.join(".venv").join("Scripts").join("python.exe")
        } else {
            engine.join(".venv").join("bin").join("python")
        };
        if checkout.exists() {
            push(checkout, Vec::new());
        }
    }

    if cfg!(windows) {
        for minor in [14u32, 13, 12, 11] {
            push(PathBuf::from("py"), vec![format!("-3.{minor}")]);
        }
        push(PathBuf::from("py"), vec!["-3".to_string()]);
        push(PathBuf::from("python"), Vec::new());
        push(PathBuf::from("python3"), Vec::new());
    } else {
        for name in [
            "python3.14",
            "python3.13",
            "python3.12",
            "python3.11",
            "python3",
            "python",
        ] {
            push(PathBuf::from(name), Vec::new());
        }
    }
    out
}

/// Whether this install carries the engine sources local mode needs.
///
/// Installed builds ship the shell and the web assets, not the Python pipeline,
/// so the honest answer on a Store install is "no". The screen uses it to stop
/// offering an environment build that has no requirements file to read.
#[derive(serde::Serialize)]
pub struct EngineSources {
    pub dir: Option<String>,
    pub error: Option<String>,
}

#[tauri::command]
pub fn engine_sources() -> EngineSources {
    match crate::engine::engine_dir_for_setup() {
        Ok(path) => EngineSources {
            dir: Some(path.display().to_string()),
            error: None,
        },
        Err(error) => EngineSources {
            dir: None,
            error: Some(error),
        },
    }
}

/// Every candidate that answered, with the saved one first.
///
/// A missing engine checkout is not a reason to report that no Python exists:
/// the two facts are different, and an installed app usually has interpreters
/// and no sources. The checkout only contributes one extra candidate (its venv),
/// so the list is built without it and the screen says separately that local
/// mode has nowhere to run from.
pub fn report(app: &AppHandle) -> Result<Vec<PythonReport>, String> {
    let engine = crate::engine::engine_dir().ok();
    let choices = candidates(app, engine.as_deref());
    let mut reports: Vec<PythonReport> = Vec::new();
    for choice in choices {
        let report = probe_choice(&choice);
        // A launcher with no such version simply is not installed: skip it
        // rather than show four identical failures.
        if report.error.is_none() || report.major > 0 {
            reports.push(report);
        }
    }
    Ok(reports)
}

/// The interpreter to spawn the engine with: a ready candidate, or a message
/// that says what to fix.
pub fn resolve(app: &AppHandle, engine: &Path) -> Result<PythonChoice, String> {
    if let Some(choice) = saved_choice(app) {
        let report = probe_choice(&choice);
        if report.ok {
            return Ok(choice);
        }
        return Err(format!(
            "The saved Python ({}) cannot run the engine: {}",
            choice.program,
            report.summary()
        ));
    }

    let choices = candidates(app, Some(engine));
    let mut first_problem: Option<String> = None;
    for choice in choices {
        let report = probe_choice(&choice);
        if report.ok {
            return Ok(choice);
        }
        if first_problem.is_none() && (report.major > 0 || report.error.is_none()) {
            first_problem = Some(format!("{}: {}", choice.program, report.summary()));
        }
    }
    Err(match first_problem {
        Some(problem) => format!(
            "No Python with the engine's packages was found ({problem}). Open the Sandbox setup to pick an interpreter or install the requirements."
        ),
        None => "No Python interpreter was found. Install Python 3.11-3.14, then open the Sandbox setup.".to_string(),
    })
}

/// Run a command to completion, capturing its output, with a timeout.
fn run_capture(mut command: Command, timeout: Duration) -> Result<(bool, String), String> {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    let mut child = command.spawn().map_err(|e| e.to_string())?;
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let mut log = String::new();
                if let Some(mut pipe) = child.stdout.take() {
                    let _ = pipe.read_to_string(&mut log);
                }
                if let Some(mut pipe) = child.stderr.take() {
                    let mut err = String::new();
                    let _ = pipe.read_to_string(&mut err);
                    if !err.is_empty() {
                        log.push_str(&err);
                    }
                }
                return Ok((status.success(), log));
            }
            Ok(None) => {
                if started.elapsed() > timeout {
                    let _ = child.kill();
                    return Err(format!("timed out after {}s", timeout.as_secs()));
                }
                std::thread::sleep(Duration::from_millis(120));
            }
            Err(error) => return Err(error.to_string()),
        }
    }
}

/// Install the engine's requirements into an interpreter the user already has.
pub fn install_requirements(app: &AppHandle, python: &str) -> PrepareResult {
    let Ok(engine) = crate::engine::engine_dir_for_setup() else {
        return PrepareResult {
            ok: false,
            log: "The engine checkout was not found, so there are no requirements to install."
                .into(),
            python: None,
            choice: None,
        };
    };
    let mut command = Command::new(python);
    command
        .arg("-m")
        .arg("pip")
        .arg("install")
        .arg("--upgrade")
        .arg("-r")
        .arg(engine.join("requirements.txt"))
        .arg("-r")
        .arg(engine.join("requirements-workbench.txt"))
        .current_dir(&engine);
    let _ = app;
    match run_capture(command, INSTALL_TIMEOUT) {
        Ok((ok, log)) => PrepareResult {
            ok,
            log,
            python: ok.then(|| python.to_string()),
            choice: ok.then(|| PythonChoice {
                program: python.to_string(),
                args: Vec::new(),
            }),
        },
        Err(error) => PrepareResult {
            ok: false,
            log: error,
            python: None,
            choice: None,
        },
    }
}

/// Look for `uv` next to the app, then on PATH — the installer we prefer,
/// because it pins a Python without shipping one.
fn find_uv(app: &AppHandle) -> Option<PathBuf> {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let name = if cfg!(windows) { "uv.exe" } else { "uv" };
            let beside = dir.join(name);
            if beside.exists() {
                return Some(beside);
            }
        }
    }
    let _ = app;
    let probe = Command::new("uv")
        .arg("--version")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    matches!(probe, Ok(status) if status.success()).then(|| PathBuf::from("uv"))
}

/// Build a private environment for the engine, then install the requirements.
///
/// `uv` when available (it can fetch a matching CPython by itself), otherwise
/// the standard library's `venv` on an interpreter the machine already has.
pub fn prepare_env(app: &AppHandle) -> PrepareResult {
    let Ok(engine) = crate::engine::engine_dir_for_setup() else {
        return PrepareResult {
            ok: false,
            log: "The engine checkout was not found.".into(),
            python: None,
            choice: None,
        };
    };
    let Ok(dir) = managed_env_dir(app) else {
        return PrepareResult {
            ok: false,
            log: "No app config directory to put the environment in.".into(),
            python: None,
            choice: None,
        };
    };
    let mut log = String::new();

    if let Some(uv) = find_uv(app) {
        log.push_str("Using uv to build a private environment.\n");
        let create = Command::new(&uv);
        let mut create = create;
        create
            .arg("venv")
            .arg("--python")
            .arg("3.12")
            .arg(&dir)
            .current_dir(&engine);
        match run_capture(create, INSTALL_TIMEOUT) {
            Ok((true, out)) => log.push_str(&out),
            Ok((false, out)) => log.push_str(&format!("uv venv failed:\n{out}")),
            Err(error) => log.push_str(&format!("uv venv failed: {error}\n")),
        }
        let python = if cfg!(windows) {
            dir.join("Scripts").join("python.exe")
        } else {
            dir.join("bin").join("python")
        };
        if python.exists() {
            let install = Command::new(&uv);
            let mut install = install;
            install
                .arg("pip")
                .arg("install")
                .arg("--python")
                .arg(&python)
                .arg("-r")
                .arg(engine.join("requirements.txt"))
                .arg("-r")
                .arg(engine.join("requirements-workbench.txt"))
                .current_dir(&engine);
            match run_capture(install, INSTALL_TIMEOUT) {
                Ok((true, out)) => log.push_str(&out),
                Ok((false, out)) => log.push_str(&format!("uv pip install failed:\n{out}")),
                Err(error) => log.push_str(&format!("uv pip install failed: {error}\n")),
            }
            let program = python.to_string_lossy().to_string();
            let report = probe(&program, &[]);
            return PrepareResult {
                ok: report.ok,
                log: format!("{log}\n{}", report.summary()),
                python: Some(program.clone()),
                choice: Some(PythonChoice {
                    program,
                    args: Vec::new(),
                }),
            };
        }
        log.push_str("uv did not produce an interpreter; falling back to venv.\n");
    } else {
        log.push_str("uv was not found; using the standard library's venv.\n");
    }

    // Fallback: an interpreter the machine already has creates the env.
    let Ok(choice) = resolve(app, &engine) else {
        return PrepareResult {
            ok: false,
            log: format!("{log}No working Python was found to build an environment with."),
            python: None,
            choice: None,
        };
    };
    let mut create = Command::new(&choice.program);
    create.args(&choice.args).arg("-m").arg("venv").arg(&dir);
    match run_capture(create, INSTALL_TIMEOUT) {
        Ok((true, out)) => log.push_str(&out),
        Ok((false, out)) => log.push_str(&format!("venv failed:\n{out}")),
        Err(error) => log.push_str(&format!("venv failed: {error}\n")),
    }
    let python = if cfg!(windows) {
        dir.join("Scripts").join("python.exe")
    } else {
        dir.join("bin").join("python")
    };
    if !python.exists() {
        return PrepareResult {
            ok: false,
            log: format!("{log}The environment was not created."),
            python: None,
            choice: None,
        };
    }
    let program = python.to_string_lossy().to_string();
    let mut install = Command::new(&program);
    install
        .arg("-m")
        .arg("pip")
        .arg("install")
        .arg("--upgrade")
        .arg("-r")
        .arg(engine.join("requirements.txt"))
        .arg("-r")
        .arg(engine.join("requirements-workbench.txt"))
        .current_dir(&engine);
    match run_capture(install, INSTALL_TIMEOUT) {
        Ok((true, out)) => log.push_str(&out),
        Ok((false, out)) => log.push_str(&format!("pip install failed:\n{out}")),
        Err(error) => log.push_str(&format!("pip install failed: {error}\n")),
    }
    let report = probe(&program, &[]);
    PrepareResult {
        ok: report.ok,
        log: format!("{log}\n{}", report.summary()),
        python: Some(program.clone()),
        choice: Some(PythonChoice {
            program,
            args: Vec::new(),
        }),
    }
}

// ---- commands -------------------------------------------------------------

#[tauri::command]
pub fn engine_python_report(app: AppHandle) -> Result<Vec<PythonReport>, String> {
    report(&app)
}

#[tauri::command]
pub fn engine_set_python(
    app: AppHandle,
    program: String,
    args: Vec<String>,
) -> Result<PythonReport, String> {
    if program.trim().is_empty() {
        return Err("Pick an interpreter first.".into());
    }
    let choice = PythonChoice { program, args };
    let report = probe_choice(&choice);
    if !report.ok {
        return Err(format!(
            "That interpreter cannot run the engine: {}",
            report.summary()
        ));
    }
    save_choice(&app, &choice)?;
    Ok(report)
}

#[tauri::command]
pub fn engine_install_requirements(app: AppHandle, python: String) -> PrepareResult {
    install_requirements(&app, &python)
}

#[tauri::command]
pub fn engine_prepare_env(app: AppHandle) -> PrepareResult {
    prepare_env(&app)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(patch: impl FnOnce(&mut PythonReport)) -> PythonReport {
        let mut report = PythonReport {
            program: "python".into(),
            args: vec![],
            version: "3.12.7".into(),
            major: 3,
            minor: 12,
            bits: 64,
            ok: true,
            missing: vec![],
            gdal: Some("3.9.2".into()),
            proj: Some("9.4.0".into()),
            in_venv: false,
            error: None,
        };
        patch(&mut report);
        report
    }

    #[test]
    fn summary_reads_the_reason_first() {
        let broken = sample(|r| r.error = Some("not a working Python: usage".into()));
        assert_eq!(broken.summary(), "not a working Python: usage");

        let incomplete = sample(|r| {
            r.ok = false;
            r.missing = vec!["rasterio".into(), "fastapi".into()];
        });
        assert_eq!(incomplete.summary(), "missing rasterio, fastapi");

        let ready = sample(|_| {});
        assert_eq!(ready.summary(), "GDAL 3.9.2 · PROJ 9.4.0");
    }

    #[test]
    fn a_program_that_cannot_run_is_reported_not_panicked() {
        let report = probe("sitesurveyor-no-such-python", &[]);
        assert!(!report.ok);
        assert!(report.error.is_some());
        assert!(!report.missing.is_empty());
    }

    #[test]
    fn the_probe_covers_what_the_engine_imports() {
        assert!(REQUIRED_MODULES.contains(&"rasterio"));
        assert!(REQUIRED_MODULES.contains(&"fastapi"));
        assert!(REQUIRED_MODULES.contains(&"uvicorn"));
        assert!(MIN_PYTHON < MAX_PYTHON);
    }
}
