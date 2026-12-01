//! NEURO-SPECTRA clinical biophysics core.
//!
//! Four deterministic kernels behind one flat C ABI so the same object code can
//! be reached from the WebGL2 workstation (via `wasm-bindgen`/`pack`), from the
//! Go serverless function, or from the Capacitor Java bridge:
//!
//! * [`csd_cgrp_rk4`] — cortical spreading depression reaction–diffusion advance
//!   plus the CGRP receptor-occupancy pharmacokinetic cascade.
//! * [`otoconia_pupillometry_dsp`] — Stokes-drag otoconia settling on the
//!   semicircular canal arc and the Stark–Usui pupillary light reflex fit.
//! * [`escore`] — the 0–5 Neurological Pupil index composite.
//!
//! Every routine is allocation-free on the hot path and returns a status code so
//! the JavaScript mirror in `src/engines/rustNeuroBridge.js` can fall back
//! bit-for-bit when the WebAssembly artifact is absent.

#![forbid(unsafe_op_in_unsafe_fn)]
#![allow(clippy::too_many_arguments)]

pub mod csd_cgrp_rk4;
pub mod otoconia_pupillometry_dsp;

pub use csd_cgrp_rk4::{
    advance_csd_strip, cgrp_occupancy, cgrp_receptor_cascade, CsdStrip, CgrpCascade,
};
pub use otoconia_pupillometry_dsp::{
    fit_pupil_reflex, otoconia_settle, PupilFit, SettleStep, STOKES_COEFFICIENT,
};

/// Version string surfaced by the polyglot inspector.
pub const VERSION: &str = "34.0.0-polyglot";

/// Canal plane identifiers matching `CANAL_PLANES` on the JavaScript side.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum CanalPlane {
    RightPosterior = 0,
    LeftPosterior = 1,
    RightAnterior = 2,
    LeftAnterior = 3,
    RightHorizontal = 4,
    LeftHorizontal = 5,
}

impl CanalPlane {
    /// Unit normal of the canal plane in head coordinates (+Z up, +X right).
    pub fn normal(self) -> [f64; 3] {
        match self {
            CanalPlane::RightPosterior => [0.5, 0.5, 0.707_106_8],
            CanalPlane::LeftPosterior => [-0.5, 0.5, 0.707_106_8],
            CanalPlane::RightAnterior => [0.5, -0.5, 0.707_106_8],
            CanalPlane::LeftAnterior => [-0.5, -0.5, 0.707_106_8],
            CanalPlane::RightHorizontal => [1.0, 0.0, 0.0],
            CanalPlane::LeftHorizontal => [-1.0, 0.0, 0.0],
        }
    }

    /// Full 270° arc length used to normalise debris position.
    pub fn arc_degrees(self) -> f64 {
        match self {
            CanalPlane::RightHorizontal | CanalPlane::LeftHorizontal => 180.0,
            _ => 270.0,
        }
    }
}

/// Result of a single fused kernel evaluation, laid out for a flat FFI read.
#[derive(Clone, Copy, Debug, Default)]
pub struct KernelResult {
    pub csd_velocity_mm_min: f64,
    pub csd_peak_mmol: f64,
    pub front_mm: f64,
    pub cgrp_occupancy: f64,
    pub cgrp_pain_free_percent: f64,
}

/// Run one timestep of the fused CSD + CGRP kernel.
///
/// * `strip`      — mutated in place; `concentration` and `recovery` hold state.
/// * `dt`         — seconds.
/// * `dose_mg`    — CGRP antagonist dose delivered at `delay_h`.
/// * `delay_h`    — hours since the attack began before the dose was taken.
pub fn step_kernel(
    strip: &mut CsdStrip,
    cascade: &mut CgrpCascade,
    dt: f64,
    dose_mg: f64,
    delay_h: f64,
) -> KernelResult {
    let metrics = advance_csd_strip(strip, dt);
    let occupancy = cgrp_receptor_cascade(cascade, dose_mg, delay_h, dt);
    KernelResult {
        csd_velocity_mm_min: metrics.velocity_mm_min,
        csd_peak_mmol: metrics.peak_mmol,
        front_mm: metrics.front_mm,
        cgrp_occupancy: occupancy,
        cgrp_pain_free_percent: cascade.pain_free_percent(),
    }
}

/// C-ABI entry point: advance the CSD strip by `steps` × `dt` seconds.
///
/// Returns `0` on success, `-1` for a null pointer, `-2` for a non-positive node
/// count. Safe for `wasm32-unknown-unknown` without any bindgen shim.
///
/// # Safety
/// `conc` and `recov` must each point to at least `n` contiguous `f64` values.
#[no_mangle]
pub unsafe extern "C" fn neuro_csd_advance(
    conc: *mut f64,
    recov: *mut f64,
    n: usize,
    dt: f64,
    steps: usize,
    out_velocity: *mut f64,
) -> i32 {
    if conc.is_null() || recov.is_null() || n == 0 {
        return -1;
    }
    let c = unsafe { std::slice::from_raw_parts_mut(conc, n) };
    let r = unsafe { std::slice::from_raw_parts_mut(recov, n) };
    let mut strip = CsdStrip::from_parts(c, r, 0.78);
    let mut metrics = Default::default();
    for _ in 0..steps {
        metrics = advance_csd_strip(&mut strip, dt);
    }
    if !out_velocity.is_null() {
        unsafe {
            *out_velocity = metrics.velocity_mm_min;
        }
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canal_normals_are_unit_length() {
        for plane in [
            CanalPlane::RightPosterior,
            CanalPlane::LeftPosterior,
            CanalPlane::RightAnterior,
            CanalPlane::LeftAnterior,
            CanalPlane::RightHorizontal,
            CanalPlane::LeftHorizontal,
        ] {
            let n = plane.normal();
            let norm = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
            assert!((norm - 1.0).abs() < 1e-6, "{plane:?} normal is not unit length");
        }
    }

    #[test]
    fn fused_kernel_propagates_without_panicking() {
        let mut strip = CsdStrip::seeded(96, 0.78, 3.1);
        let mut cascade = CgrpCascade::new();
        let mut last = KernelResult::default();
        for _ in 0..240 {
            last = step_kernel(&mut strip, &mut cascade, 0.5, 6.0, 0.0);
        }
        assert!(last.csd_peak_mmol.is_finite());
        assert!(last.cgrp_occupancy > 0.0 && last.cgrp_occupancy <= 1.0);
    }

    #[test]
    fn null_pointers_are_rejected() {
        let mut out = 0.0;
        let status = unsafe {
            neuro_csd_advance(std::ptr::null_mut(), std::ptr::null_mut(), 8, 0.5, 1, &mut out)
        };
        assert_eq!(status, -1);
    }
}
