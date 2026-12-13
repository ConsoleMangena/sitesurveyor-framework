"""
The sandbox workspace as a file system the operator can actually browse.

The engine already owns four folders in a state directory: raws, regional
context, the outputs the console and the runs write into, and the console's
saved scripts. `/files` exposes only the flat top of the outputs folder, which
is enough for a list but not for a folder tree: no subfolders, no rename, no
delete, no upload into a chosen place.

This module is the safe middle: one place that turns a relative workspace path
into a real path, and refuses anything that would escape the four folders. The
API layer stays thin — it only translates exceptions into HTTP.

Paths travel as POSIX-style strings relative to the workspace root (`""` is the
root itself, `outputs/2024/ndvi.tif` is a file two folders down), so the same
id is safe in a URL query and readable in a log line.
"""

from __future__ import annotations

import shutil
from pathlib import Path
from typing import Any

import src.config as cfg


class WorkspaceError(Exception):
    """A request the workspace refuses, with the status the API should answer."""

    def __init__(self, status: int, detail: str) -> None:
        super().__init__(detail)
        self.status = status
        self.detail = detail


def roots() -> dict[str, Path]:
    """The folders a browser may see, by the name it shows them under.

    `scripts` sits beside `outputs` in the state dir, and the three engine
    folders are the layer groups — browsing them is how a file becomes a layer.
    """
    return {
        "outputs": Path(cfg.OUT),
        "raw": Path(cfg.RAW),
        "external": Path(cfg.EXTERNAL),
        "scripts": Path(cfg.OUT).parent / "scripts",
    }


def file_kind(path: Path) -> str:
    """The artifact kind a name implies, for an icon rather than for logic."""
    suffix = path.suffix.lower()
    if suffix in {".pdf", ".md", ".txt", ".json"}:
        return "document"
    if suffix == ".png":
        return "image"
    if suffix == ".csv":
        return "table"
    if suffix in {".kml", ".kmz", ".geojson"}:
        return "gis"
    if suffix in {".tif", ".tiff", ".geotiff"}:
        return "raster"
    return "other"


def _segments(path: str) -> list[str]:
    """Split a workspace path, refusing the shapes that mean something else."""
    if not path:
        return []
    if path.startswith("/") or path.startswith("\\"):
        raise WorkspaceError(400, "workspace paths are relative to the workspace root")
    parts = [part for part in path.replace("\\", "/").split("/") if part not in ("", ".")]
    if any(part == ".." for part in parts):
        raise WorkspaceError(400, "workspace paths cannot climb out with '..'")
    return parts


def resolve(path: str) -> Path:
    """A real path inside the workspace, or a refusal.

    The check is on the resolved path, not on the string, so a symlink pointing
    out of the workspace is refused as well.
    """
    parts = _segments(path)
    if not parts:
        raise WorkspaceError(400, "name a folder or a file inside the workspace")
    root_name, *rest = parts
    root = roots().get(root_name)
    if root is None:
        raise WorkspaceError(
            404,
            f"unknown workspace folder '{root_name}' — the workspace holds "
            + ", ".join(sorted(roots())),
        )
    base = root.resolve()
    target = base.joinpath(*rest) if rest else base
    # resolve(strict=False) still collapses symlinks that exist along the way.
    candidate = target.resolve()
    if candidate != base and base not in candidate.parents:
        raise WorkspaceError(400, "that path leaves the workspace folder it names")
    return candidate


def _entry(path: Path, rel: str, name: str | None = None) -> dict[str, Any]:
    """One row. `name` overrides the on-disk name for a workspace folder.

    `cfg.OUT` is per-site (`outputs/<slug>_<hash>` once a site is isolated), so
    the folder the browser calls "outputs" can live under a generated name; the
    label stays the workspace name the operator knows.
    """
    is_dir = path.is_dir()
    stat = path.stat()
    return {
        "name": name or path.name,
        "path": rel,
        "type": "dir" if is_dir else "file",
        "kind": "dir" if is_dir else file_kind(path),
        "size_bytes": 0 if is_dir else stat.st_size,
        "mtime": stat.st_mtime,
    }


def _parts(path: str) -> list[dict[str, str]]:
    """Breadcrumb for a path, starting at the workspace root."""
    crumbs = [{"name": "Workspace", "path": ""}]
    walked: list[str] = []
    for part in _segments(path):
        walked.append(part)
        crumbs.append({"name": part, "path": "/".join(walked)})
    return crumbs


def listing(path: str = "") -> dict[str, Any]:
    """What sits in a folder, folders first, each with the size the tree shows."""
    if not path:
        entries = []
        for name in sorted(roots()):
            folder = roots()[name]
            folder.mkdir(parents=True, exist_ok=True)
            entries.append(_entry(folder, name, name))
        return {"path": "", "parent": None, "parts": _parts(""), "entries": entries}

    target = resolve(path)
    if not target.exists():
        raise WorkspaceError(404, f"no such folder: {path}")
    if not target.is_dir():
        raise WorkspaceError(400, f"{path} is a file, not a folder")
    entries = [
        _entry(child, f"{path.rstrip('/')}/{child.name}")
        for child in target.iterdir()
        if not child.name.startswith(".")  # dotfiles are engine bookkeeping
    ]
    entries.sort(key=lambda entry: (entry["type"] != "dir", entry["name"].lower()))
    parent = path.rstrip("/").rsplit("/", 1)[0] if "/" in path.rstrip("/") else ""
    return {"path": path, "parent": parent, "parts": _parts(path), "entries": entries}


def _clean_name(name: str) -> str:
    """A single new name, not a path: folders are entered, not spelled."""
    candidate = name.strip()
    if not candidate or candidate in {".", ".."}:
        raise WorkspaceError(400, "give the entry a name")
    if "/" in candidate or "\\" in candidate:
        raise WorkspaceError(400, "a name cannot contain a path separator")
    if candidate.startswith("."):
        raise WorkspaceError(400, "a name cannot start with a dot")
    return candidate


def make_folder(path: str) -> dict[str, Any]:
    """Create the folder at `path`, including any missing parents inside it."""
    target = resolve(path)
    if target.exists():
        raise WorkspaceError(409, f"{path} already exists")
    target.mkdir(parents=True)
    return {"status": "created", "path": path, "entry": _entry(target, path)}


def rename(path: str, name: str) -> dict[str, Any]:
    """Rename in place: a rename never moves an entry between folders."""
    source = resolve(path)
    if not source.exists():
        raise WorkspaceError(404, f"no such entry: {path}")
    clean = _clean_name(name)
    target = source.parent / clean
    if target == source:
        return {"status": "unchanged", "path": path}
    if target.exists():
        raise WorkspaceError(409, f"{clean} already exists here")
    source.rename(target)
    new_path = f"{path.rstrip('/').rsplit('/', 1)[0]}/{clean}" if "/" in path.rstrip("/") else clean
    return {"status": "renamed", "path": new_path, "entry": _entry(target, new_path)}


def delete(path: str, recursive: bool = False) -> dict[str, Any]:
    """Remove a file, or a folder that is empty — or, on request, its whole tree."""
    target = resolve(path)
    if not target.exists():
        raise WorkspaceError(404, f"no such entry: {path}")
    if target.is_dir():
        if target == roots().get(_segments(path)[0]):
            raise WorkspaceError(400, f"refusing to delete the workspace folder '{_segments(path)[0]}'")
        children = list(target.iterdir())
        if children and not recursive:
            held = "1 entry" if len(children) == 1 else f"{len(children)} entries"
            raise WorkspaceError(409, f"{path} is not empty: it holds {held}. Empty it, or delete it with recursion.")
        if recursive:
            shutil.rmtree(target)
        else:
            target.rmdir()
    else:
        target.unlink()
        for sidecar in (target.with_suffix(".src"), target.with_suffix(".scenes")):
            sidecar.unlink(missing_ok=True)
    return {"status": "deleted", "path": path}


def save_upload(path: str, filename: str, source) -> dict[str, Any]:
    """Copy an uploaded stream into the named folder, refusing to overwrite.

    Overwriting by accident loses an artifact the operator did not mean to
    replace; they can delete the old file first, deliberately.
    """
    folder = resolve(path)
    if not folder.exists():
        raise WorkspaceError(404, f"no such folder: {path}")
    if not folder.is_dir():
        raise WorkspaceError(400, f"{path} is a file, not a folder")
    root_name = _segments(path)[0]
    root = roots()[root_name].resolve()
    name = _clean_name(Path(filename or "").name)
    target = folder / name
    if target.exists():
        raise WorkspaceError(409, f"{name} already exists here — rename or delete it first")
    written = 0
    with target.open("wb") as handle:
        while True:
            chunk = source.read(1024 * 1024)
            if not chunk:
                break
            written += len(chunk)
            handle.write(chunk)
    rel = target.relative_to(root).as_posix()
    return {
        "status": "uploaded",
        "path": f"{root_name}/{rel}",
        "entry": _entry(target, f"{root_name}/{rel}"),
        "size_bytes": written,
    }

def _relative(target: Path) -> str:
    """The workspace path of a resolved file, whichever folder it landed in."""
    for name, root in roots().items():
        base = root.resolve()
        if target == base:
            return name
        if base in target.parents:
            return f"{name}/{target.relative_to(base).as_posix()}"
    raise WorkspaceError(400, "that entry is outside the workspace")


def _destination(path: str, to: str) -> tuple[Path, Path]:
    """The source, and where it lands, for a move or a copy.

    The destination is always a folder that already exists inside the workspace:
    a rename is `/ws/rename`, and a move that also created folders would let a
    typo build a tree.
    """
    source = resolve(path)
    if not source.exists():
        raise WorkspaceError(404, f"no such entry: {path}")
    if source == roots().get(_segments(path)[0]):
        raise WorkspaceError(400, f"refusing to move the workspace folder '{_segments(path)[0]}'")
    folder = resolve(to)
    if not folder.exists():
        raise WorkspaceError(404, f"no such folder: {to}")
    if not folder.is_dir():
        raise WorkspaceError(400, f"{to} is a file, not a folder")
    if source.is_dir() and (folder == source or source in folder.parents):
        raise WorkspaceError(400, "a folder cannot be moved or copied into itself")
    if folder == source.parent:
        raise WorkspaceError(400, f"{path} is already in that folder")
    target = folder / source.name
    if target.exists():
        raise WorkspaceError(409, f"{source.name} already exists in {to or 'the workspace root'}")
    return source, target


def move(path: str, to: str) -> dict[str, Any]:
    """Move a file or a whole folder into another workspace folder."""
    source, target = _destination(path, to)
    shutil.move(str(source), str(target))
    landing = _relative(target)
    return {"status": "moved", "path": landing, "entry": _entry(target, landing)}


def copy(path: str, to: str) -> dict[str, Any]:
    """Copy a file, or a folder with its tree, into another workspace folder."""
    source, target = _destination(path, to)
    if source.is_dir():
        shutil.copytree(source, target)
    else:
        shutil.copy2(source, target)
    landing = _relative(target)
    return {"status": "copied", "path": landing, "entry": _entry(target, landing)}


# Editing stops at half a megabyte: past that a browser textarea is the wrong
# tool and the file should be downloaded, not posted through the API.
TEXT_LIMIT_BYTES = 512 * 1024


def read_text(path: str) -> dict[str, Any]:
    """A file's text, for the editor and the preview pane."""
    target = resolve(path)
    if not target.exists():
        raise WorkspaceError(404, f"no such file: {path}")
    if not target.is_file():
        raise WorkspaceError(400, f"{path} is a folder")
    size = target.stat().st_size
    if size > TEXT_LIMIT_BYTES:
        raise WorkspaceError(
            400,
            f"{path} is {size / 1024 / 1024:.1f} MB — too large to edit here, download it instead",
        )
    try:
        text = target.read_text(encoding="utf-8")
    except UnicodeDecodeError as error:
        raise WorkspaceError(400, f"{path} is not a UTF-8 text file") from error
    return {"path": path, "text": text, "size_bytes": size}


def create_text(path: str, text: str) -> dict[str, Any]:
    """Make a new text file — a console script, a note, a small table."""
    target = resolve(path)
    if target.exists():
        raise WorkspaceError(409, f"{path} already exists")
    if not target.parent.is_dir():
        # A workspace folder is created on demand, the way the script store does
        # it; any other missing folder is a typo, not an invitation.
        if target.parent == roots().get(_segments(path)[0]).resolve():
            target.parent.mkdir(parents=True, exist_ok=True)
        else:
            raise WorkspaceError(404, f"no such folder: {_relative(target.parent)}")
    target.write_text(text, encoding="utf-8", newline="")
    landing = _relative(target)
    return {"status": "created", "path": landing, "entry": _entry(target, landing)}


def save_text(path: str, text: str) -> dict[str, Any]:
    """Replace an existing text file's contents; it never creates one."""
    target = resolve(path)
    if not target.exists():
        raise WorkspaceError(404, f"no such file: {path}")
    if not target.is_file():
        raise WorkspaceError(400, f"{path} is a folder")
    target.write_text(text, encoding="utf-8", newline="")
    return {"status": "saved", "path": path, "entry": _entry(target, path)}
