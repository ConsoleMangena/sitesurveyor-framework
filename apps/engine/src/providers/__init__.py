"""Data providers behind one selectable interface.

DE Africa (WCS) remains the primary source -- the engine is calibrated on
its coverages and they are Africa-only. The STAC provider (`stac.py`) is the
fallback for AOIs outside DE Africa coverage, built on Sentinel-2 L2A /
Copernicus DEM COGs read window-by-window through WarpedVRT rather than
downloaded whole.
"""
