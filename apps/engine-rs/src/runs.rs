//! The runs a workspace has made, read from the sidecars they left.
//!
//! Every method run writes `outputs/<method>-<stamp>.tif` and a sidecar naming
//! the method, its weights, the inputs it read and what it had to resample. The
//! files are the history; this is the index of it, so the Sandbox can list,
//! compare and re-open a run instead of asking an operator to read JSON.
//!
//! What counts as a run is decided from the file's contents, not its name: an
//! object carrying both `method` and `output`. A dossier, a settings export or
//! any other JSON that landed in `outputs/` fails that test and is left alone.
//! A sidecar that does not parse is skipped for the same reason — one torn file
//! must not cost the operator the rest of the list.
//!
//! Each row is built rather than copied: only the keys the panel reads are
//! carried over, and a key the sidecar predates is left out instead of being
//! written as `null`, so a client can tell "this run had nothing resampled"
//! from "this run is older than the field".

use std::path::Path;
use std::time::UNIX_EPOCH;

use serde_json::{Map, Value};

/// The sidecar's own values that a row carries verbatim. Their shapes belong to
/// whoever wrote the sidecar; this module only decides which ones are worth
/// showing and lets the client read them.
const KEPT: [&str; 7] = [
    "created",
    "scores",
    "grid",
    "resampled",
    "resampled_masks",
    "inputs",
    "limitations",
];

/// Every run sidecar in `outputs`, newest first.
///
/// `outputs/` is read at its top level only: that is where the engine writes a
/// run, and a subfolder is a workspace area an operator made, not a run. A root
/// with no `outputs/` is an empty list, not an error — a workspace that has run
/// nothing yet looks the same as one whose folder has not been created.
///
/// Order is by `created`, falling back to the file's modification time when a
/// sidecar predates that field. Ties, including two files that share an mtime to
/// the millisecond, are broken by sidecar name so the list does not shuffle
/// between two identical requests.
pub fn list(root: &Path) -> Vec<Value> {
    let outputs = root.join("outputs");
    let Ok(entries) = std::fs::read_dir(&outputs) else {
        return Vec::new();
    };
    let mut rows: Vec<(i64, String, Value)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() || !is_json(&path) {
            continue;
        }
        let Some(Value::Object(sidecar)) = crate::state::read_json(&path) else {
            // Unreadable, unparsable, or not an object: nothing to list.
            continue;
        };
        let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        let relative = format!("outputs/{name}");
        let Some(row) = row_for(&sidecar, &relative) else {
            continue;
        };
        let key = sidecar
            .get("created")
            .and_then(created_ms)
            .or_else(|| modified_ms(&path))
            .unwrap_or(0);
        rows.push((key, relative, row));
    }
    rows.sort_by(|left, right| right.0.cmp(&left.0).then_with(|| left.1.cmp(&right.1)));
    rows.into_iter().map(|(_, _, row)| row).collect()
}

/// One row, or `None` when the document is not a run sidecar.
///
/// `method` is an object in the sidecars this engine writes, holding the id and
/// the title; an older one named the method in a bare string, and that string is
/// then both the id and the title — a run must not show up nameless in a list
/// that is meant to be read by a person.
fn row_for(sidecar: &Map<String, Value>, relative: &str) -> Option<Value> {
    let method = sidecar.get("method")?;
    let output = sidecar.get("output")?.as_str()?;
    let id = match method {
        Value::String(id) => id.as_str(),
        Value::Object(fields) => fields.get("id")?.as_str()?,
        _ => return None,
    };
    let title = match method {
        Value::Object(fields) => fields.get("title").and_then(Value::as_str).unwrap_or(id),
        _ => id,
    };

    let mut row = Map::new();
    row.insert("method".to_string(), Value::String(id.to_string()));
    row.insert("title".to_string(), Value::String(title.to_string()));
    row.insert("output".to_string(), Value::String(output.to_string()));
    row.insert("sidecar".to_string(), Value::String(relative.to_string()));
    for key in KEPT {
        let Some(value) = sidecar.get(key) else {
            continue;
        };
        // A present-but-empty field says nothing a client can use, and
        // `limitations` is the one field a row promises is text.
        if value.is_null() || (key == "limitations" && !value.is_string()) {
            continue;
        }
        row.insert(key.to_string(), value.clone());
    }
    Some(Value::Object(row))
}

fn is_json(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| extension.eq_ignore_ascii_case("json"))
}

/// A sidecar's `created` as milliseconds since the epoch. Anything that is not
/// an RFC 3339 string is not a time this can order by.
fn created_ms(value: &Value) -> Option<i64> {
    let text = value.as_str()?;
    chrono::DateTime::parse_from_rfc3339(text.trim())
        .ok()
        .map(|stamp| stamp.timestamp_millis())
}

fn modified_ms(path: &Path) -> Option<i64> {
    let elapsed = std::fs::metadata(path)
        .ok()?
        .modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()?;
    Some(elapsed.as_millis() as i64)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// A fresh workspace root per test: a previous run's sidecars must not end
    /// up in this one's list.
    fn scratch(name: &str) -> std::path::PathBuf {
        let root = std::env::temp_dir().join(format!(
            "engine-runs-{name}-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("outputs")).expect("workspace");
        root
    }

    fn write(root: &Path, name: &str, document: &Value) {
        std::fs::write(root.join("outputs").join(name), format!("{document}\n"))
            .expect("write sidecar");
    }

    #[test]
    fn two_sidecars_come_back_newest_first_with_the_listed_keys() {
        let root = scratch("order");
        write(
            &root,
            "minerals-orogenic-gold-1.json",
            &json!({
                "method": {
                    "id": "minerals.orogenic-gold",
                    "version": "1.0.0",
                    "domain": "minerals",
                    "title": "Orogenic gold",
                },
                "created": "2024-05-01T09:00:00Z",
                "output": "outputs/minerals-orogenic-gold-1.tif",
                "grid": { "width": 12, "height": 10, "cell_m": 30.0 },
                "inputs": { "dem": "data/raw/dem.tif" },
                "weights": { "gold_veins": 1.0 },
                "criteria": [],
                "resampled": ["dem"],
                "resampled_masks": [],
                "scores": { "min": 0.0, "max": 1.0, "mean": 0.4, "scored": 10 },
                "limitations": "A screening surface, not a resource estimate.",
            }),
        );
        write(
            &root,
            "water-groundwater-1.json",
            &json!({
                "method": {
                    "id": "water.groundwater",
                    "version": "1.0.0",
                    "domain": "water",
                    "title": "Groundwater potential",
                },
                "created": "2024-06-02T08:30:00Z",
                "output": "outputs/water-groundwater-1.tif",
                "grid": { "width": 12, "height": 10, "cell_m": 30.0 },
                "inputs": { "dem": "data/raw/dem.tif" },
                "resampled": [],
                "resampled_masks": ["landcover"],
                "scores": { "min": 0.0, "max": 1.0, "mean": 0.62, "scored": 12 },
                "limitations": "A screening surface, not a borehole prognosis.",
            }),
        );

        let rows = list(&root);

        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["sidecar"], "outputs/water-groundwater-1.json");
        assert_eq!(rows[1]["sidecar"], "outputs/minerals-orogenic-gold-1.json");
        assert_eq!(rows[0]["method"], "water.groundwater");
        assert_eq!(rows[0]["title"], "Groundwater potential");
        assert_eq!(rows[0]["output"], "outputs/water-groundwater-1.tif");
        assert_eq!(rows[0]["created"], "2024-06-02T08:30:00Z");
        assert_eq!(rows[0]["scores"]["mean"], 0.62);
        assert_eq!(rows[0]["grid"]["cell_m"], 30.0);
        assert_eq!(rows[0]["resampled"], json!([]));
        assert_eq!(rows[0]["resampled_masks"], json!(["landcover"]));
        assert_eq!(rows[0]["inputs"]["dem"], "data/raw/dem.tif");
        assert_eq!(
            rows[0]["limitations"],
            "A screening surface, not a borehole prognosis."
        );
        assert_eq!(rows[1]["resampled"], json!(["dem"]));

        let mut keys: Vec<&str> = rows[0]
            .as_object()
            .expect("a row is an object")
            .keys()
            .map(String::as_str)
            .collect();
        keys.sort_unstable();
        assert_eq!(
            keys,
            [
                "created",
                "grid",
                "inputs",
                "limitations",
                "method",
                "output",
                "resampled",
                "resampled_masks",
                "scores",
                "sidecar",
                "title",
            ]
        );
        // The method's weights and criteria stay in the sidecar: the list points
        // at a run, it does not repeat it.
        for not_a_row_field in ["weights", "criteria", "needs", "review"] {
            assert!(
                rows[0].get(not_a_row_field).is_none(),
                "{not_a_row_field} is not part of a row"
            );
        }
    }

    #[test]
    fn a_dossier_in_outputs_is_not_a_run() {
        let root = scratch("dossier");
        write(
            &root,
            "dossier-1717000000000.json",
            &json!({
                "generated_by": "sitesurveyor-engine 0.1.0",
                "generated_at_ms": 1_717_000_000_000i64,
                "aoi": { "lat": -1.3, "lon": 36.8, "half_deg": 0.05 },
                "layers": [],
                "limitations": "Summary dossier from the workspace as it stands.",
            }),
        );
        // A method with no output has no surface to point at, so it is not a run
        // either — the row exists to open the file.
        write(
            &root,
            "half-a-run.json",
            &json!({ "method": { "id": "soil.regolith" } }),
        );

        assert!(list(&root).is_empty());
    }

    #[test]
    fn an_unparsable_sidecar_is_skipped() {
        let root = scratch("broken");
        std::fs::write(
            root.join("outputs").join("torn.json"),
            "{ \"method\": { \"id\": \"water.spring\",\n",
        )
        .expect("write torn sidecar");
        write(
            &root,
            "soil-regolith-1.json",
            &json!({
                "method": { "id": "soil.regolith", "title": "Regolith thickness" },
                "created": "2024-01-02T00:00:00Z",
                "output": "outputs/soil-regolith-1.tif",
            }),
        );

        let rows = list(&root);

        assert_eq!(rows.len(), 1, "one torn file must not cost the whole list");
        assert_eq!(rows[0]["sidecar"], "outputs/soil-regolith-1.json");
        assert_eq!(rows[0]["title"], "Regolith thickness");
    }

    #[test]
    fn an_old_sidecar_without_the_resampled_fields_still_lists() {
        let root = scratch("old");
        write(
            &root,
            "soil-regolith-2.json",
            &json!({
                "method": "soil.regolith",
                "created": "2023-11-04T12:00:00+00:00",
                "output": "outputs/soil-regolith-2.tif",
                "scores": { "mean": 0.5, "scored": 4 },
            }),
        );

        let rows = list(&root);

        assert_eq!(rows.len(), 1);
        let row = &rows[0];
        assert_eq!(row["method"], "soil.regolith");
        // A sidecar that names its method only by id has no other title to show.
        assert_eq!(row["title"], "soil.regolith");
        assert_eq!(row["output"], "outputs/soil-regolith-2.tif");
        assert_eq!(row["scores"]["mean"], 0.5);
        for absent in [
            "grid",
            "resampled",
            "resampled_masks",
            "inputs",
            "limitations",
        ] {
            assert!(
                row.get(absent).is_none(),
                "{absent} must be omitted, not null"
            );
        }
    }

    #[test]
    fn a_sidecar_without_created_sorts_by_its_mtime() {
        let root = scratch("mtime");
        write(
            &root,
            "old.json",
            &json!({
                "method": "water.spring",
                "created": "2001-01-01T00:00:00Z",
                "output": "outputs/old.tif",
            }),
        );
        // No `created`: the file was written now, so its mtime is the only time
        // it has, and it is newer than 2001.
        write(
            &root,
            "fresh.json",
            &json!({ "method": "water.spring", "output": "outputs/fresh.tif" }),
        );

        let rows = list(&root);

        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["sidecar"], "outputs/fresh.json");
        assert!(
            rows[0].get("created").is_none(),
            "a sidecar without created has none to report"
        );
        assert_eq!(rows[1]["sidecar"], "outputs/old.json");
    }
}
