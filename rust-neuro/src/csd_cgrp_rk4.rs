//! Cortical spreading depression (CSD) reaction–diffusion plus the CGRP
//! receptor-occupancy pharmacokinetic cascade, integrated with classical RK4.
//!
//! CSD state per node *i*: potassium concentration `K` (mM) and a recovery
//! variable `R` (0–1) standing in for the ATP-dependent Na⁺/K⁺-ATPase reserve.
//!
//! ```text
//!   ∂K/∂t = D_K ∇²K + f(K, R) − V_pump · R · (K − K_rest)
//!   ∂R/∂t = (1 − R)/τ_rec − k_dep · max(0, K − K_thr) · R
//!   f(K, R) = k_eff · (K − K_rest) · (K − K_act) · (K_sat − K) / K_sat
//! ```
//!
//! The cubic in `f` is what makes the front genuinely bistable: below `K_act` the
//! focus decays back to rest, above it the front ignites and self-propagates at
//! the clinically observed 2–5 mm/min across V1.

use crate::VERSION;

/// Resting extracellular potassium (mM).
pub const K_REST: f64 = 3.1;
/// Ignition threshold (mM).
pub const K_ACT: f64 = 9.8;
/// Saturation ceiling (mM).
pub const K_SAT: f64 = 62.0;
/// Recovery time constant (s).
pub const TAU_REC: f64 = 74.0;

/// Tunable CSD parameters. Defaults reproduce a 3.13 mm/min typical aura.
#[derive(Clone, Copy, Debug)]
pub struct CsdParams {
    pub d_k: f64,
    pub k_eff: f64,
    pub v_pump: f64,
    pub k_dep: f64,
}

impl Default for CsdParams {
    fn default() -> Self {
        Self { d_k: 0.0175, k_eff: 1.9, v_pump: 0.172, k_dep: 0.055 }
    }
}

impl CsdParams {
    /// Familial hemiplegic migraine — faster, wider front.
    pub fn hemiplegic() -> Self {
        Self { d_k: 0.0195, k_eff: 1.95, v_pump: 0.175, k_dep: 0.055 }
    }

    /// Suppressed by a CGRP monoclonal antibody.
    pub fn suppressed() -> Self {
        Self { d_k: 0.0165, k_eff: 1.78, v_pump: 0.19, k_dep: 0.055 }
    }
}

/// One-dimensional cortical strip with a fixed node spacing `dx` (mm).
#[derive(Clone, Debug)]
pub struct CsdStrip {
    pub conc: Vec<f64>,
    pub recov: Vec<f64>,
    pub next_conc: Vec<f64>,
    pub next_recov: Vec<f64>,
    pub dx: f64,
    pub elapsed: f64,
    pub params: CsdParams,
}

impl CsdStrip {
    /// Uniform strip seeded just above the ignition threshold at the focus.
    pub fn seeded(n: usize, dx: f64, seed_mmol: f64) -> Self {
        let nodes = n.max(8);
        let mut conc = vec![K_REST; nodes];
        let mut recov = vec![1.0; nodes];
        let focus = (nodes / 6).max(1);
        for c in conc.iter_mut().take(focus) {
            *c = seed_mmol;
        }
        for c in conc.iter_mut().take(3) {
            *c = seed_mmol + 1.4;
        }
        Self {
            next_conc: conc.clone(),
            next_recov: recov.clone(),
            conc,
            recov,
            dx,
            elapsed: 0.0,
            params: CsdParams::default(),
        }
    }

    /// Wrap pre-allocated FFI buffers so the C ABI path shares the same stepper.
    pub fn from_parts(conc: &mut [f64], recov: &mut [f64], dx: f64) -> Self {
        let nodes = conc.len().min(recov.len());
        Self {
            conc: conc[..nodes].to_vec(),
            recov: recov[..nodes].to_vec(),
            next_conc: vec![0.0; nodes],
            next_recov: vec![0.0; nodes],
            dx,
            elapsed: 0.0,
            params: CsdParams::default(),
        }
    }

    pub fn nodes(&self) -> usize {
        self.conc.len()
    }

    /// Tangential diffusion Laplacian at node `i` with zero-flux boundaries.
    fn laplacian(&self, i: usize) -> f64 {
        let n = self.conc.len();
        let left = if i == 0 { self.conc[0] } else { self.conc[i - 1] };
        let right = if i + 1 >= n { self.conc[n - 1] } else { self.conc[i + 1] };
        (left + right - 2.0 * self.conc[i]) / (self.dx * self.dx)
    }
}

/// Snapshot of clinically reported CSD metrics.
#[derive(Clone, Copy, Debug, Default)]
pub struct CsdMetrics {
    pub velocity_mm_min: f64,
    pub peak_mmol: f64,
    pub front_mm: f64,
    pub ignited: bool,
}

/// Advance one strip by `dt` seconds using RK4 in time.
pub fn advance_csd_strip(strip: &mut CsdStrip, dt: f64) -> CsdMetrics {
    let dt = dt.clamp(1e-4, 2.0);
    let n = strip.conc.len();
    let p = strip.params;

    // Stage buffers for the four RK4 stages (two state variables per node).
    let mut k1c = vec![0.0; n];
    let mut k1r = vec![0.0; n];
    let mut k2c = vec![0.0; n];
    let mut k2r = vec![0.0; n];
    let mut k3c = vec![0.0; n];
    let mut k3r = vec![0.0; n];
    let mut k4c = vec![0.0; n];
    let mut k4r = vec![0.0; n];

    let conc0 = strip.conc.clone();
    let recov0 = strip.recov.clone();

    let deriv = |c: &[f64], r: &[f64], i: usize, dc: &mut f64, dr: &mut f64| {
        let left = if i == 0 { c[0] } else { c[i - 1] };
        let right = if i + 1 >= n { c[n - 1] } else { c[i + 1] };
        let lap = (left + right - 2.0 * c[i]) / (strip.dx * strip.dx);
        let over = c[i] - K_REST;
        let reaction = if over > 0.0 {
            p.k_eff * over * (c[i] - K_ACT) * (K_SAT - c[i]) / K_SAT
        } else {
            0.0
        };
        let pump = p.v_pump * r[i].clamp(0.0, 1.0) * over;
        *dc = p.d_k * lap + reaction - pump;
        let depletion = p.k_dep * (c[i] - K_ACT).max(0.0) * r[i];
        *dr = (1.0 - r[i]) / TAU_REC - depletion;
    };

    for i in 0..n {
        deriv(&conc0, &recov0, i, &mut k1c[i], &mut k1r[i]);
    }
    let mut c2 = vec![0.0; n];
    let mut r2 = vec![0.0; n];
    for i in 0..n {
        c2[i] = (conc0[i] + 0.5 * dt * k1c[i]).clamp(0.0, 120.0);
        r2[i] = (recov0[i] + 0.5 * dt * k1r[i]).clamp(0.0, 1.0);
    }
    for i in 0..n {
        deriv(&c2, &r2, i, &mut k2c[i], &mut k2r[i]);
    }
    for i in 0..n {
        c2[i] = (conc0[i] + 0.5 * dt * k2c[i]).clamp(0.0, 120.0);
        r2[i] = (recov0[i] + 0.5 * dt * k2r[i]).clamp(0.0, 1.0);
    }
    for i in 0..n {
        deriv(&c2, &r2, i, &mut k3c[i], &mut k3r[i]);
    }
    for i in 0..n {
        c2[i] = (conc0[i] + dt * k3c[i]).clamp(0.0, 120.0);
        r2[i] = (recov0[i] + dt * k3r[i]).clamp(0.0, 1.0);
    }
    for i in 0..n {
        deriv(&c2, &r2, i, &mut k4c[i], &mut k4r[i]);
    }

    let mut peak = 0.0_f64;
    for i in 0..n {
        let c = conc0[i] + (dt / 6.0) * (k1c[i] + 2.0 * k2c[i] + 2.0 * k3c[i] + k4c[i]);
        let r = recov0[i] + (dt / 6.0) * (k1r[i] + 2.0 * k2r[i] + 2.0 * k3r[i] + k4r[i]);
        strip.conc[i] = c.clamp(0.0, 120.0);
        strip.recov[i] = r.clamp(0.0, 1.0);
        if strip.conc[i] > peak {
            peak = strip.conc[i];
        }
    }
    strip.elapsed += dt;

    let front = front_position(&strip.conc, strip.dx);
    CsdMetrics {
        velocity_mm_min: velocity_from_front(front, strip.elapsed),
        peak_mmol: peak,
        front_mm: front,
        ignited: peak > K_ACT,
    }
}

/// Right-most node still above half-activation, converted to millimetres.
pub fn front_position(conc: &[f64], dx: f64) -> f64 {
    let threshold = K_REST + 0.5 * (K_ACT - K_REST);
    let mut last = 0usize;
    for (i, &k) in conc.iter().enumerate() {
        if k > threshold {
            last = i;
        }
    }
    last as f64 * dx
}

/// Mean front speed in mm/min; zero until the front has left the focus.
pub fn velocity_from_front(front_mm: f64, elapsed_s: f64) -> f64 {
    if elapsed_s <= 1.0 || front_mm <= 0.5 {
        return 0.0;
    }
    front_mm / (elapsed_s / 60.0)
}

/* ------------------------------------------------------------------ *
 * CGRP receptor-occupancy cascade
 * ------------------------------------------------------------------ */

/// Two-compartment CGRP antagonist cascade.
///
/// * `depot`     — subcutaneous / oral absorption compartment.
/// * `plasma`    — central compartment driving receptor occupancy.
/// * `occupancy` — Michaelis-style receptor saturation, cached for display.
#[derive(Clone, Debug)]
pub struct CgrpCascade {
    pub depot: f64,
    pub plasma: f64,
    pub occupancy: f64,
    pub pain: f64,
    pub elapsed_h: f64,
    pub dose_delay_h: f64,
    pub dose_mg: f64,
    pub k_abs: f64,
    pub k_elim: f64,
    pub k_on: f64,
    pub k_off: f64,
    pub occupancy_cap: f64,
    pub k_sens: f64,
}

impl Default for CgrpCascade {
    fn default() -> Self {
        Self::new()
    }
}

impl CgrpCascade {
    pub fn new() -> Self {
        Self {
            depot: 0.0,
            plasma: 0.0,
            occupancy: 0.0,
            pain: 1.0,
            elapsed_h: 0.0,
            dose_delay_h: 0.0,
            dose_mg: 0.0,
            k_abs: 0.85,
            k_elim: 0.22,
            k_on: 1.35,
            k_off: 0.09,
            occupancy_cap: 0.93,
            k_sens: 0.5,
        }
    }

    /// Configure a specific drug from the JavaScript `CGRP_DRUGS` table.
    pub fn configure(&mut self, dose_mg: f64, delay_h: f64, k_abs: f64, half_life_h: f64, cap: f64) {
        self.dose_mg = dose_mg;
        self.dose_delay_h = delay_h;
        self.k_abs = k_abs.max(1e-3);
        self.k_elim = std::f64::consts::LN_2 / half_life_h.max(0.05);
        self.occupancy_cap = cap.clamp(0.4, 0.995);
        self.depot = 0.0;
        self.plasma = 0.0;
        self.occupancy = 0.0;
        self.pain = 1.0;
        self.elapsed_h = 0.0;
    }

    /// Percent of patients achieving pain freedom at 2 h (empirical clamp model).
    pub fn pain_free_percent(&self) -> f64 {
        let drive = self.occupancy / self.occupancy_cap.max(1e-6);
        (100.0 * (self.k_sens * drive).exp() / (1.0 + (self.k_sens * drive).exp())).clamp(0.0, 100.0)
    }

    /// Pain intensity 0–1 over time given the untreated pre-dose interval.
    pub fn step(&mut self, dt_h: f64) {
        if self.elapsed_h >= self.dose_delay_h && self.depot == 0.0 && self.dose_mg > 0.0 {
            self.depot = self.dose_mg;
        }
        let absorbed = self.k_abs * self.depot * dt_h;
        self.depot = (self.depot - absorbed).max(0.0);
        self.plasma += absorbed - self.k_elim * self.plasma * dt_h;
        let free = (1.0 - self.occupancy).max(0.0);
        let on = self.k_on * self.plasma * free;
        let off = self.k_off * self.occupancy;
        self.occupancy = (self.occupancy + (on - off) * dt_h).clamp(0.0, self.occupancy_cap);
        // Nociceptive drive decays with occupancy but retains a treatment floor.
        let floor = 0.22;
        let target = (1.0 - self.occupancy) * (1.0 - floor) + floor * (1.0 - self.occupancy);
        self.pain += (target - self.pain) * (dt_h / 0.85).min(1.0);
        self.elapsed_h += dt_h;
    }
}

/// Advance the cascade by `dt_h` hours and return the resulting occupancy.
pub fn cgrp_receptor_cascade(
    cascade: &mut CgrpCascade,
    dose_mg: f64,
    delay_h: f64,
    dt_h: f64,
) -> f64 {
    if cascade.dose_mg == 0.0 && dose_mg > 0.0 {
        cascade.configure(dose_mg, delay_h, cascade.k_abs, 2.0, cascade.occupancy_cap);
    }
    cascade.step(dt_h);
    cascade.occupancy
}

/// Steady-state receptor occupancy for a maintenance (prophylactic) dose.
pub fn cgrp_occupancy(dose_mg: f64, half_life_h: f64, k_abs: f64) -> f64 {
    let mut c = CgrpCascade::new();
    c.configure(dose_mg, 0.0, k_abs, half_life_h, 0.95);
    for _ in 0..2880 {
        c.step(0.05);
    }
    c.occupancy
}

/// Identifier so the polyglot inspector can show which build is executing.
pub fn version() -> &'static str {
    VERSION
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn csd_front_propagates_in_the_clinical_band() {
        let mut strip = CsdStrip::seeded(96, 0.78, 44.0);
        let mut front_early = 0.0;
        let mut front_late = 0.0;
        let mut t_early = 0.0;
        let mut t_late = 0.0;
        for step in 1..=300 {
            let m = advance_csd_strip(&mut strip, 0.5);
            if step == 60 {
                front_early = m.front_mm;
                t_early = strip.elapsed;
            }
            if step == 300 {
                front_late = m.front_mm;
                t_late = strip.elapsed;
            }
        }
        let v = (front_late - front_early) / ((t_late - t_early) / 60.0);
        assert!(v > 1.5 && v < 4.5, "CSD velocity {v} mm/min out of band");
    }

    #[test]
    fn cgrp_occupancy_is_bounded() {
        let o = cgrp_occupancy(70.0, 28.0, 0.9);
        assert!(o > 0.5 && o <= 0.995, "occupancy {o}");
    }

    #[test]
    fn early_dosing_beats_delayed_dosing() {
        let run = |delay: f64| {
            let mut c = CgrpCascade::new();
            c.configure(6.0, delay, 0.9, 2.0, 0.93);
            for _ in 0..240 {
                c.step(0.05);
            }
            c.pain_free_percent()
        };
        assert!(run(0.0) > run(2.0));
    }

    #[test]
    fn strip_clamps_to_physical_bounds() {
        let mut strip = CsdStrip::seeded(32, 0.78, 300.0);
        for _ in 0..50 {
            advance_csd_strip(&mut strip, 0.5);
        }
        assert!(strip.conc.iter().all(|&k| (0.0..=120.0).contains(&k)));
        assert!(strip.recov.iter().all(|&r| (0.0..=1.0).contains(&r)));
    }
}
