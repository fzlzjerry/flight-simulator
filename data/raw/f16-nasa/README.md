# NASA TP-1538 F-16 aerodynamic tables (digitized)

* **Origin:** Nguyen, L. T., Ogburn, M. E., Gilbert, W. P., Kibler, K. S., Brown, P. W., Deal, P. L.,
  *Simulator Study of Stall/Post-Stall Characteristics of a Fighter Airplane With Relaxed Longitudinal
  Static Stability*, NASA TP-1538, December 1979. NTRS 19800005879
  (https://ntrs.nasa.gov/citations/19800005879, mirror:
  https://archive.org/download/NASA_NTRS_Archive_19800005879/NASA_NTRS_Archive_19800005879.pdf).
  Work of the US Government — public use permitted.
* **Digitization:** the `.dat` files are copied unmodified from the University of Minnesota F-16 nonlinear
  simulation package by R. S. Russell (2003):
  https://dept.aem.umn.edu/~balas/darpa_sec/software/F16Simulation.tar.gz
  (sha256 of the tarball as downloaded 2026-10-02:
  `c26f0b1c206fcaf4af16e8cafe845227da1ce75900266bd53e7f7b95e1f22349`).
  Only the numeric tables are used; no code from that package is copied.
* **Layout:** whitespace-separated values, first argument varying fastest (Fortran order).
  Breakpoints: `ALPHA1` (−20…90°, 20 pts), `ALPHA2` (−20…45°, 14 pts), `BETA1` (−30…30°, 19 pts),
  `DH1` (−25,−10,0,10,25°), `DH2` (−25,0,25°). Units: degrees, nondimensional coefficients.
* **Conventions:** base tables are for LEF = 25°; LEF increments scale with (1 − δlef/25);
  aileron tables at δa = 20°, rudder tables at δr = 30°. Signs: δh+ trailing edge down (nose down),
  δa+ left roll, δr+ nose left. Damping derivatives per radian of p̂ = pb/2V, q̂ = qc̄/2V, r̂ = rb/2V.
  `CN9999`/`CL9999` are ΔCnβ/ΔClβ per degree of β, `CM9999` is ΔCm(α), `ETA_DH1` is η_δh.
* Converted to SI/JSON by `tools/import-f16-nasa.ts` → `data/aircraft/f16c.json`.
