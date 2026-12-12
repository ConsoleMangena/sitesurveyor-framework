import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

# Import the engine config before any test module imports rasterio: config
# points PROJ_DATA at pyproj's database, and a rasterio that initialises
# first cannot find proj.db afterwards. Loading it here makes single-file
# test runs behave like full-suite runs.
import src.config as _cfg  # noqa: F401,E402
