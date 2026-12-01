// Package neuro implements the deterministic clinical scoring kernels that back
// the Vercel serverless endpoint. The JavaScript engines are authoritative for
// interactive work; this package exists so a quote audit, NIHSS total or RACE
// interpretation can be reproduced server-side for charting and appeals.
package neuro

import "math"

// NIHSSItem is one scorable element of the 0–42 National Institutes of Health
// Stroke Scale. Items 5 and 6 are split into a/b limbs, giving 15 fields across
// the 11 published categories.
type NIHSSItem struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	Max   int    `json:"max"`
}

// NIHSSItems mirrors the JavaScript NIHSS_ITEMS table exactly.
var NIHSSItems = []NIHSSItem{
	{"1a", "Level of consciousness", 3},
	{"1b", "LOC questions", 2},
	{"1c", "LOC commands", 2},
	{"2", "Best gaze", 2},
	{"3", "Visual fields", 3},
	{"4", "Facial palsy", 3},
	{"5a", "Motor — left arm", 4},
	{"5b", "Motor — right arm", 4},
	{"6a", "Motor — left leg", 4},
	{"6b", "Motor — right leg", 4},
	{"7", "Limb ataxia", 2},
	{"8", "Sensory", 2},
	{"9", "Best language", 3},
	{"10", "Dysarthria", 2},
	{"11", "Extinction / inattention", 2},
}

// NIHSSResult is the scored total plus its clinical band.
type NIHSSResult struct {
	Total     int    `json:"total"`
	Category  string `json:"category"`
	Severity  string `json:"severity"`
	LVOSuspect bool  `json:"lvoSuspect"`
	ThrombolysisCandidate bool `json:"thrombolysisCandidate"`
}

// ScoreNIHSS sums the 15 fields, clamping each to its published maximum.
func ScoreNIHSS(scores map[string]int) NIHSSResult {
	total := 0
	for _, item := range NIHSSItems {
		v := scores[item.ID]
		if v < 0 {
			v = 0
		}
		if v > item.Max {
			v = item.Max
		}
		total += v
	}
	res := NIHSSResult{Total: total}
	switch {
	case total == 0:
		res.Category, res.Severity = "No stroke symptoms", "NONE"
	case total <= 4:
		res.Category, res.Severity = "Minor stroke", "MINOR"
	case total <= 15:
		res.Category, res.Severity = "Moderate stroke", "MODERATE"
	case total <= 20:
		res.Category, res.Severity = "Moderate to severe stroke", "MODERATE_SEVERE"
	default:
		res.Category, res.Severity = "Severe stroke", "SEVERE"
	}
	res.LVOSuspect = total >= 10
	res.ThrombolysisCandidate = total >= 4 && total <= 25
	return res
}

// RACEItem is one field of the Rapid Arterial oCclusion Evaluation.
type RACEItem struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	Max   int    `json:"max"`
}

// RACEItems are scored 0–2 with the gaze field capped at 1.
var RACEItems = []RACEItem{
	{"facial", "Facial palsy", 2},
	{"arm", "Arm motor", 2},
	{"leg", "Leg motor", 2},
	{"gaze", "Head / gaze deviation", 1},
	{"language", "Language / aphasia", 2},
}

// RACEResult reports the 0–9 total and whether it crosses the LVO threshold.
type RACEResult struct {
	Score        int    `json:"score"`
	LVOPredicted bool   `json:"lvoPredicted"`
	Action       string `json:"action"`
}

// ScoreRACE computes the RACE total; ≥5 triggers the LVO pathway.
func ScoreRACE(scores map[string]int) RACEResult {
	total := 0
	for _, item := range RACEItems {
		v := scores[item.ID]
		if v < 0 {
			v = 0
		}
		if v > item.Max {
			v = item.Max
		}
		total += v
	}
	res := RACEResult{Score: total, LVOPredicted: total >= 5}
	if res.LVOPredicted {
		res.Action = "Activate the large-vessel occlusion pathway — CTA and thrombectomy-center transfer."
	} else {
		res.Action = "Continue standard stroke-code workflow; reassess serially."
	}
	return res
}

// ABCD2Item is one field of the transient ischaemic attack risk score.
type ABCD2Item struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	Max   int    `json:"max"`
}

// ABCD2Items sum to a maximum of 7.
var ABCD2Items = []ABCD2Item{
	{"age", "Age ≥ 60", 1},
	{"bp", "Blood pressure ≥ 140/90", 1},
	{"clinical", "Clinical features", 2},
	{"duration", "Duration of symptoms", 2},
	{"diabetes", "Diabetes mellitus", 1},
}

// ABCD2Result reports the 0–7 total and the two-day stroke risk band.
type ABCD2Result struct {
	Total       int     `json:"total"`
	TwoDayRisk  float64 `json:"twoDayRiskPercent"`
	Disposition string  `json:"disposition"`
}

// ScoreABCD2 sums the five weighted items.
func ScoreABCD2(scores map[string]int) ABCD2Result {
	total := 0
	for _, item := range ABCD2Items {
		v := scores[item.ID]
		if v < 0 {
			v = 0
		}
		if v > item.Max {
			v = item.Max
		}
		total += v
	}
	res := ABCD2Result{Total: total}
	switch {
	case total <= 3:
		res.TwoDayRisk, res.Disposition = 1.0, "Low risk — expedited outpatient workup within 72 h"
	case total <= 5:
		res.TwoDayRisk, res.Disposition = 4.1, "Moderate risk — admit for observation and immediate workup"
	default:
		res.TwoDayRisk, res.Disposition = 8.1, "High risk — urgent admission, dual antiplatelet if eligible"
	}
	return res
}

// DDKBurst holds the syllable-onset timestamps of a diadochokinetic task.
type DDKBurst struct {
	OnsetsMs []float64 `json:"onsetsMs"`
}

// DDKMetrics is the derived speech-motor profile.
type DDKMetrics struct {
	RateSylPerSec float64 `json:"rateSylPerSec"`
	JitterPercent float64 `json:"jitterPercent"`
	CVPercent     float64 `json:"cvPercent"`
	Interpretation string `json:"interpretation"`
}

// AnalyzeDDK derives syllabic rate, period jitter and coefficient of variation
// from onset timestamps. A rate below 3.6 syl/s with jitter above 25 % indicates
// slowed, irregular dysarthria (left MCA distribution).
func AnalyzeDDK(onsetsMs []float64) DDKMetrics {
	if len(onsetsMs) < 3 {
		return DDKMetrics{Interpretation: "Insufficient syllables for a stable estimate"}
	}
	intervals := make([]float64, 0, len(onsetsMs)-1)
	for i := 1; i < len(onsetsMs); i++ {
		d := (onsetsMs[i] - onsetsMs[i-1]) / 1000.0
		if d > 0.02 {
			intervals = append(intervals, d)
		}
	}
	if len(intervals) < 2 {
		return DDKMetrics{Interpretation: "Onsets too dense to resolve — resample the recording"}
	}
	mean := 0.0
	for _, d := range intervals {
		mean += d
	}
	mean /= float64(len(intervals))
	jitter := 0.0
	for _, d := range intervals {
		jitter += math.Abs(d - mean)
	}
	jitter = (jitter / float64(len(intervals))) / mean * 100.0
	variance := 0.0
	for _, d := range intervals {
		variance += (d - mean) * (d - mean)
	}
	variance /= float64(len(intervals))
	cv := math.Sqrt(variance) / mean * 100.0
	rate := 1.0 / mean
	res := DDKMetrics{
		RateSylPerSec:  math.Round(rate*100) / 100,
		JitterPercent:  math.Round(jitter*100) / 100,
		CVPercent:      math.Round(cv*100) / 100,
	}
	switch {
	case rate < 3.6 && cv > 20:
		res.Interpretation = "SLOWED_DDK_DYSARTHRIA — slowed and irregular; upper-motor-neuron or extrapyramidal pattern"
	case rate < 3.6:
		res.Interpretation = "SLOWED_DDK_DYSARTHRIA — slowed but regular; spastic dysarthria"
	case cv > 25:
		res.Interpretation = "ATAXIC_DDK — irregular at normal rate; cerebellar dysarthria"
	default:
		res.Interpretation = "NORMATIVE — rate and regularity within published norms"
	}
	return res
}

// TriangleArea is the Heron-style area of the vowel quadrilateral in F2×F1 space.
func TriangleArea(p1, p2, p3 [2]float64) float64 {
	a := math.Abs((p1[0]*(p2[1]-p3[1]) + p2[0]*(p3[1]-p1[1]) + p3[0]*(p1[1]-p2[1])) / 2.0)
	return a
}

// TVSA reports the triangular vowel-space area (Hz²) of the three corner vowels
// in F2 × F1 space, plus the formant centralisation ratio against the published
// 285 000 Hz² normative reference.
func TVSA(vowels [3][2]float64) map[string]float64 {
	area := TriangleArea(vowels[0], vowels[1], vowels[2])
	return map[string]float64{
		"tVSA":   math.Round(area),
		"fcr":    math.Round(285000.0/area*100) / 100,
		"normHz": 285000,
	}
}
