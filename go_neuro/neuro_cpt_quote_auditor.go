package neuro

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"math"
	"strings"
)

// ProcedurePrice is a single neurology CPT/HCPCS reference price pair.
type ProcedurePrice struct {
	CPT        string  `json:"cpt"`
	Label      string  `json:"label"`
	HOPD       float64 `json:"hopd"`
	ASC        float64 `json:"asc"`
	Clinic     float64 `json:"clinic"`
	UnitsPerVial int   `json:"unitsPerVial"`
	DrugPerUnit  float64 `json:"drugPerUnit"`
}

// QuotePrices is the transparent reference schedule used by every audit.
var QuotePrices = map[string]ProcedurePrice{
	"brain-mri":     {CPT: "70553", Label: "MRI brain with and without contrast", HOPD: 4800, ASC: 1450, Clinic: 980},
	"botox-migraine": {CPT: "64615", Label: "Chemodenervation, chronic migraine (155 U)", HOPD: 3900, ASC: 2200, Clinic: 1750, UnitsPerVial: 100, DrugPerUnit: 18.5},
	"video-eeg":     {CPT: "95720", Label: "Long-term video EEG monitoring, 24–48 h", HOPD: 2650, ASC: 2300, Clinic: 1900},
	"ncs-emg":       {CPT: "95910", Label: "Nerve conduction studies with EMG, 4 extremities", HOPD: 890, ASC: 640, Clinic: 520},
	"lumbar-puncture": {CPT: "62270", Label: "Diagnostic lumbar puncture", HOPD: 780, ASC: 420, Clinic: 310},
	"eeg-routine":   {CPT: "95819", Label: "Routine EEG, awake and asleep", HOPD: 620, ASC: 340, Clinic: 280},
}

// QuoteLine is one billed service under audit.
type QuoteLine struct {
	ProcedureID string   `json:"procedureId"`
	SiteOfCare  string   `json:"siteOfCare"`
	Billed      float64  `json:"billed"`
	Units       int      `json:"units"`
	Modifiers   []string `json:"modifiers"`
}

// Wastage flags discarded Botox units that a vial-sharing protocol could recover.
type Wastage struct {
	Vials          int     `json:"vials"`
	OrderedUnits   int     `json:"orderedUnits"`
	DiscardedUnits int     `json:"discardedUnits"`
	RecoverableUSD float64 `json:"recoverableUsd"`
}

// LineAudit is the per-line verdict.
type LineAudit struct {
	ProcedureID   string   `json:"procedureId"`
	Label         string   `json:"label"`
	CPT           string   `json:"cpt"`
	SiteOfCare    string   `json:"siteOfCare"`
	Billed        float64  `json:"billed"`
	FairPrice     float64  `json:"fairPrice"`
	Savings       float64  `json:"savings"`
	SavingsPct    float64  `json:"savingsPercent"`
	ModifierIssues []string `json:"modifierIssues"`
	Wastage       *Wastage `json:"wastage,omitempty"`
}

// QuoteAudit is the full report returned to the browser.
type QuoteAudit struct {
	Lines        []LineAudit `json:"lines"`
	TotalBilled  float64     `json:"totalBilled"`
	TotalFair    float64     `json:"totalFair"`
	TotalSavings float64     `json:"totalSavings"`
	SavingsPct   float64     `json:"savingsPercent"`
	Findings     []string    `json:"findings"`
	Digest       string      `json:"digest"`
}

func fairPrice(p ProcedurePrice, site string) float64 {
	switch strings.ToUpper(site) {
	case "ASC":
		return p.ASC
	case "CLINIC":
		return p.Clinic
	default:
		return p.HOPD
	}
}

// AuditQuote computes site-of-care savings, modifier defects and Botox wastage.
func AuditQuote(lines []QuoteLine) QuoteAudit {
	audit := QuoteAudit{Lines: make([]LineAudit, 0, len(lines))}
	for _, line := range lines {
		price, ok := QuotePrices[line.ProcedureID]
		if !ok {
			continue
		}
		fair := fairPrice(price, line.SiteOfCare) * float64(max(line.Units, 1))
		entry := LineAudit{
			ProcedureID: line.ProcedureID,
			Label:       price.Label,
			CPT:         price.CPT,
			SiteOfCare:  strings.ToUpper(line.SiteOfCare),
			Billed:      line.Billed,
			FairPrice:   fair,
			Savings:     math.Max(0, line.Billed-fair),
		}
		if line.Billed > 0 {
			entry.SavingsPct = math.Round(entry.Savings/line.Billed*10000) / 100
		}
		entry.ModifierIssues = auditModifiers(line, price)
		if price.UnitsPerVial > 0 {
			ordered := price.UnitsPerVial * int(math.Ceil(float64(155)/float64(price.UnitsPerVial)))
			discarded := ordered - 155
			entry.Wastage = &Wastage{
				Vials:          ordered / price.UnitsPerVial,
				OrderedUnits:   ordered,
				DiscardedUnits: discarded,
				RecoverableUSD: math.Round(float64(discarded)*price.DrugPerUnit*100) / 100,
			}
			if discarded > 0 {
				audit.Findings = append(audit.Findings,
					fmt.Sprintf("%s discards %d U (%.2f USD) of onabotulinumtoxinA — schedule a second patient in the same session to vial-share.",
						price.CPT, discarded, entry.Wastage.RecoverableUSD))
			}
		}
		if entry.Savings > 250 {
			audit.Findings = append(audit.Findings,
				fmt.Sprintf("%s billed %s at %.0f USD against a %.0f USD %s fair price — %.0f USD recoverable (%.1f %%).",
					price.CPT, entry.SiteOfCare, line.Billed, fair, entry.SiteOfCare, entry.Savings, entry.SavingsPct))
		}
		audit.TotalBilled += line.Billed
		audit.TotalFair += fair
		audit.TotalSavings += entry.Savings
		audit.Lines = append(audit.Lines, entry)
	}
	audit.TotalBilled = math.Round(audit.TotalBilled*100) / 100
	audit.TotalFair = math.Round(audit.TotalFair*100) / 100
	audit.TotalSavings = math.Round(audit.TotalSavings*100) / 100
	if audit.TotalBilled > 0 {
		audit.SavingsPct = math.Round(audit.TotalSavings/audit.TotalBilled*10000) / 100
	}
	sum := sha256.Sum256([]byte(fmt.Sprintf("%v|%.2f|%.2f", audit.Lines, audit.TotalBilled, audit.TotalSavings)))
	audit.Digest = hex.EncodeToString(sum[:])
	return audit
}

// auditModifiers applies the NCCI/bundling rules the quote auditor enforces.
func auditModifiers(line QuoteLine, price ProcedurePrice) []string {
	issues := []string{}
	has := func(m string) bool {
		for _, x := range line.Modifiers {
			if strings.EqualFold(x, m) {
				return true
			}
		}
		return false
	}
	if price.CPT == "64615" {
		if !has("JZ") && !has("JW") {
			issues = append(issues, "64615 requires JW (discarded drug) or JZ (no waste) — claim will deny without it.")
		}
		if has("JW") && has("JZ") {
			issues = append(issues, "JW and JZ are mutually exclusive on the same line.")
		}
		if has("50") {
			issues = append(issues, "64615 is bilateral by report; modifier 50 is not payable.")
		}
	}
	if strings.HasPrefix(price.CPT, "95") && !has("26") && !has("TC") && line.SiteOfCare == "HOPD" {
		issues = append(issues, "Technical and professional components are bundled in the HOPD setting; split with 26/TC only if billed separately.")
	}
	return issues
}

// AppealRequest captures the inputs for a CGRP prior-authorization letter.
type AppealRequest struct {
	Patient          string        `json:"patient"`
	MRN              string        `json:"mrn"`
	DOB              string        `json:"dob"`
	Therapy          string        `json:"therapy"`
	Provider         string        `json:"provider"`
	NPI              string        `json:"npi"`
	FailedPreventives []FailedDrug `json:"failedPreventives"`
	MonthlyDays      int           `json:"monthlyMigraineDays"`
	MIDAS            int           `json:"midas"`
}

// FailedDrug records a prior preventive trial.
type FailedDrug struct {
	Name          string `json:"name"`
	Dose          string `json:"dose"`
	DurationWeeks int    `json:"durationWeeks"`
	Reason        string `json:"reason"`
}

// AppealLetter renders a payer-ready medical-necessity letter.
func AppealLetter(req AppealRequest) string {
	var b strings.Builder
	b.WriteString("MEDICAL NECESSITY APPEAL — CGRP MONOCLONAL ANTIBODY\n\n")
	b.WriteString("Date: " + strings.TrimSpace(req.DOB) + "\n")
	b.WriteString(fmt.Sprintf("Patient: %s (MRN %s)\n", req.Patient, req.MRN))
	b.WriteString(fmt.Sprintf("Requested therapy: %s\n", req.Therapy))
	b.WriteString(fmt.Sprintf("Prescriber: %s (NPI %s)\n\n", req.Provider, req.NPI))
	b.WriteString("CLINICAL SUMMARY\n")
	b.WriteString(fmt.Sprintf(
		" The patient meets ICHD-3 criteria for chronic migraine with %d migraine days per month and a MIDAS of %d, indicating severe disability.\n\n",
		req.MonthlyDays, req.MIDAS))
	b.WriteString("PRIOR THERAPY FAILURES\n")
	for _, f := range req.FailedPreventives {
		b.WriteString(fmt.Sprintf(" • %s %s for %d weeks — discontinued because of %s.\n", f.Name, f.Dose, f.DurationWeeks, f.Reason))
	}
	b.WriteString("\nRATIONALE\n")
	b.WriteString(" CGRP pathway blockade is supported by phase-3 randomized evidence and by AHS/AAN guidance as a first-line preventive in patients who have failed two or more conventional agents. The documented failures above satisfy the payer's step-therapy requirement.\n\n")
	b.WriteString("ATTESTATION\n I attest the information above is accurate and support this request as medically necessary.\n\n")
	b.WriteString(req.Provider + "\n")
	return b.String()
}
