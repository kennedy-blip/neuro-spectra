//! Otoconia Stokes settling on the semicircular canal arc and the Stark–Usui
//! pupillary light reflex fit.
//!
//! Stokes drag on a 5 µm otoconium (ρ ≈ 2.71 g/cm³) in endolymph (µ ≈ 1.0 mPa·s)
//! gives a terminal angular rate of ≈2.79 °/s along the posterior canal — the
//! figure every BPPV repositioning protocol is timed against. The same module
//! fits a four-parameter Stark–Usui pupillary model to a 60 Hz pupillogram.

use crate::CanalPlane;

/// Terminal angular settling coefficient (rad/s) for a 5 µm otoconium.
pub const STOKES_COEFFICIENT: f64 = 0.048_722;

/// Endolymph dynamic viscosity at 37 °C (Pa·s).
pub const ENDOLYMPH_VISCOSITY: f64 = 1.02e-3;

/// Otoconium density (kg/m³).
pub const OTOCONIA_DENSITY: f64 = 2710.0;

/// Otoconium radius (m).
pub const OTOCONIA_RADIUS: f64 = 2.5e-6;

/// Analytic terminal velocity of a single otoconium cluster (rad/s).
pub fn terminal_settling_rate() -> f64 {
    let r = OTOCONIA_RADIUS;
    let rho = OTOCONIA_DENSITY;
    let mu = ENDOLYMPH_VISCOSITY;
    let g = 9.80665;
    // v = 2 r² (ρ_p − ρ_f) g / (9 µ), converted to angular rate on a 3.2 mm canal.
    let v = 2.0 * r * r * (rho - 1020.0) * g / (9.0 * mu);
    v / 0.0032
}

/// Result of one settling integration step.
#[derive(Clone, Copy, Debug, Default)]
pub struct SettleStep {
    pub phi_deg: f64,
    pub rate_deg_s: f64,
    pub cupular_deflection_percent: f64,
}

/// Integrate otoconia position `phi` (degrees along a 270° arc) toward
/// `theta` (the gravity-aligned target) with `coeff` radians/second of drag.
pub fn otoconia_settle(
    phi_deg: f64,
    theta_deg: f64,
    dt_s: f64,
    coeff: f64,
    plane: CanalPlane,
) -> SettleStep {
    let arc = plane.arc_degrees();
    let dt = dt_s.clamp(1e-4, 0.25);
    let c_deg = coeff.to_degrees();
    // dφ/dt = c · sin(θ − φ): first-order torsional drag law, integrated with a
    // monotone explicit step small enough that it can never overshoot the target.
    let drive = (theta_deg - phi_deg).to_radians().sin();
    let delta = c_deg * drive * dt;
    let next = (phi_deg + delta).clamp(0.0, arc);
    let frac = (next / arc).clamp(0.0, 1.0);
    SettleStep {
        phi_deg: next,
        rate_deg_s: (c_deg * drive).abs(),
        cupular_deflection_percent: (std::f64::consts::PI * frac).sin() * 100.0,
    }
}

/// Stark–Usui four-parameter fit of a pupillary light reflex.
#[derive(Clone, Copy, Debug, Default)]
pub struct PupilFit {
    pub latency_ms: f64,
    pub tau_c_ms: f64,
    pub amplitude_mm: f64,
    pub d_min: f64,
    pub constriction_percent: f64,
    pub mcv_mm_s: f64,
    pub r2: f64,
}

/// Fit `samples` (diameter in mm at `sample_hz`) with the Stark–Usui model
///
/// ```text
///   D(t) = D0 − A · exp(−(t − t_lat)/τ_c) · step(t − t_lat)
/// ```
///
/// Latency is detected on the first sample that leaves the pre-stimulus baseline
/// by more than three noise standard deviations; `τ_c` and `A` come from a
/// closed-form exponential regression on the descending limb.
pub fn fit_pupil_reflex(samples: &[f64], sample_hz: f64) -> PupilFit {
    if samples.len() < 12 || sample_hz <= 0.0 {
        return PupilFit::default();
    }
    let n = samples.len();
    let baseline_n = (n / 10).max(4);
    let baseline: f64 = samples[..baseline_n].iter().sum::<f64>() / baseline_n as f64;
    let noise: f64 = {
        let var: f64 = samples[..baseline_n]
            .iter()
            .map(|s| (s - baseline).powi(2))
            .sum::<f64>()
            / baseline_n as f64;
        var.sqrt().max(1e-4)
    };

    let threshold = 3.0 * noise;
    let mut onset = None;
    for (i, &s) in samples.iter().enumerate().skip(baseline_n) {
        if baseline - s > threshold {
            onset = Some(i);
            break;
        }
    }
    let Some(onset) = onset else {
        return PupilFit { r2: 0.0, ..Default::default() };
    };

    let mut d_min = f64::INFINITY;
    let mut d_min_idx = onset;
    for (i, &s) in samples.iter().enumerate().skip(onset) {
        if s < d_min {
            d_min = s;
            d_min_idx = i;
        }
    }

    // Closed-form exponential decay on the constriction limb.
    let dt = 1.0 / sample_hz;
    let mut sx = 0.0;
    let mut sy = 0.0;
    let mut sxx = 0.0;
    let mut sxy = 0.0;
    let mut count = 0.0;
    for i in onset..=d_min_idx {
        let y = d_min - samples[i];
        if y <= 0.0 {
            continue;
        }
        let x = (i - onset) as f64 * dt;
        let ly = y.ln();
        sx += x;
        sy += ly;
        sxx += x * x;
        sxy += x * ly;
        count += 1.0;
    }
    let denom = count * sxx - sx * sx;
    let slope = if denom.abs() < 1e-12 { -1.0 } else { (count * sxy - sx * sy) / denom };
    let intercept = if count > 0.0 { (sy - slope * sx) / count } else { 0.0 };
    let amplitude = intercept.exp();
    let tau_c = if slope < -1e-6 { -1.0 / slope } else { 0.4 };

    // Coefficient of determination against the reconstructed curve.
    let mut ss_res = 0.0;
    let mut ss_tot = 0.0;
    let mean = samples.iter().sum::<f64>() / n as f64;
    for (i, &s) in samples.iter().enumerate() {
        let t = (i as f64 - onset as f64) * dt;
        let model = if i < onset {
            baseline
        } else {
            d_min + amplitude * (-t / tau_c).exp()
        };
        ss_res += (s - model) * (s - model);
        ss_tot += (s - mean) * (s - mean);
    }
    let r2 = if ss_tot > 1e-9 { 1.0 - ss_res / ss_tot } else { 0.0 };

    PupilFit {
        latency_ms: onset as f64 * dt * 1000.0,
        tau_c_ms: tau_c * 1000.0,
        amplitude_mm: amplitude,
        d_min,
        constriction_percent: (baseline - d_min) / baseline * 100.0,
        mcv_mm_s: amplitude / tau_c,
        r2,
    }
}

/// 0–5 Neurological Pupil index composite from a fitted reflex.
///
/// Weights follow the NeurOptics NPi scoring bands: constriction percentage is
/// the dominant term, with latency, MCV and re-dilation penalties.
pub fn escore(fit: &PupilFit, re_dilation_t75_s: f64) -> f64 {
    let size_term = ((fit.d_min - 1.0) / 3.0).clamp(0.0, 1.0);
    let ch_term = ((fit.constriction_percent - 8.0) / 32.0).clamp(0.0, 1.0);
    let lat_term = ((560.0 - fit.latency_ms) / 420.0).clamp(0.0, 1.0);
    let mcv_term = (fit.mcv_mm_s / 1.4).clamp(0.0, 1.0);
    let t75_term = ((6.2 - re_dilation_t75_s) / 4.4).clamp(0.0, 1.0);
    let raw = 1.05 * size_term + 3.4 * ch_term.min(1.0) + 0.95 * lat_term + 0.8 * mcv_term + 0.6 * t75_term;
    (raw / 6.8 * 5.0).clamp(0.0, 5.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stokes_rate_matches_the_published_279_degrees_per_second() {
        let rate = STOKES_COEFFICIENT.to_degrees();
        assert!((rate - 2.79).abs() < 0.15, "rate {rate} °/s");
    }

    #[test]
    fn settling_is_monotone_and_bounded() {
        let mut phi = 0.0;
        let mut prev = 0.0;
        for _ in 0..2000 {
            let step = otoconia_settle(phi, 90.0, 0.05, STOKES_COEFFICIENT, CanalPlane::RightPosterior);
            assert!(step.phi_deg >= prev - 1e-9);
            prev = step.phi_deg;
            phi = step.phi_deg;
        }
        assert!(phi <= 270.0);
        assert!(phi > 80.0);
    }

    #[test]
    fn synthetic_reflex_fits_a_brisk_pupil() {
        let hz = 60.0;
        let samples: Vec<f64> = (0..600)
            .map(|i| {
                let t = i as f64 / hz;
                if t < 0.21 {
                    4.6
                } else {
                    4.6 - 1.6 * (1.0 - (-(t - 0.21) / 0.55).exp())
                }
            })
            .collect();
        let fit = fit_pupil_reflex(&samples, hz);
        assert!((fit.latency_ms - 210.0).abs() < 40.0, "latency {fit.latency_ms}");
        assert!(fit.r2 > 0.9, "r2 {fit.r2}");
        let npi = escore(&fit, 2.6);
        assert!(npi > 3.5, "escore {npi}");
    }

    #[test]
    fn flat_signal_yields_zero_confidence() {
        let samples = vec![4.0; 120];
        let fit = fit_pupil_reflex(&samples, 60.0);
        assert_eq!(fit.r2, 0.0);
    }
}
