// Vercel Go runtime entry point for /api/neuro_biophysics.
//
// One endpoint, five kernels. The browser posts a JSON envelope and gets a JSON
// result; every kernel is a pure function of its payload, so the function is
// stateless and safe behind a CDN.
//
//	{"kernel":"nihss","scores":{"1a":0,"2":1}}
//	{"kernel":"race","scores":{"facial":2,"arm":2}}
//	{"kernel":"abcd2","scores":{"age":1,"clinical":2}}
//	{"kernel":"ddk","onsetsMs":[0,180,360]}
//	{"kernel":"tvsa","f1":[[700,1200],[500,1800],[350,900]]}
//	{"kernel":"quote","lines":[...]}
//	{"kernel":"appeal","appeal":{...}}
//	{"kernel":"health"}
package api

import (
	"encoding/json"
	"net/http"
	"os"

	neuro "github.com/kennedy-blip/neuro-spectra/go_neuro"
)

// envelope is the single request shape the front end sends.
type envelope struct {
	Kernel   string               `json:"kernel"`
	Scores   map[string]int       `json:"scores"`
	OnsetsMs []float64            `json:"onsetsMs"`
	F1       [3][2]float64        `json:"f1"`
	Lines    []neuro.QuoteLine    `json:"lines"`
	Appeal   neuro.AppealRequest  `json:"appeal"`
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Neuro-Backend", "go1.22-private")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(body); err != nil {
		// The status line is already out; nothing more can be signalled.
		return
	}
}

// Handler is the exported Vercel entry point.
func Handler(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodOptions {
		w.Header().Set("Allow", "POST, GET, OPTIONS")
		w.WriteHeader(http.StatusNoContent)
		return
	}

	if r.Method == http.MethodGet {
		writeJSON(w, http.StatusOK, map[string]any{
			"service":  "neuro-biophysics",
			"version":  "34.0.0-polyglot",
			"go":       os.Getenv("VERCEL_REGION"),
			"kernels":  []string{"nihss", "race", "abcd2", "ddk", "tvsa", "quote", "appeal", "health"},
			"clinical": true,
		})
		return
	}

	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "POST required"})
		return
	}

	var req envelope
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "malformed payload: " + err.Error()})
		return
	}

	switch req.Kernel {
	case "nihss":
		writeJSON(w, http.StatusOK, map[string]any{"kernel": "nihss", "result": neuro.ScoreNIHSS(req.Scores)})
	case "race":
		writeJSON(w, http.StatusOK, map[string]any{"kernel": "race", "result": neuro.ScoreRACE(req.Scores)})
	case "abcd2":
		writeJSON(w, http.StatusOK, map[string]any{"kernel": "abcd2", "result": neuro.ScoreABCD2(req.Scores)})
	case "ddk":
		writeJSON(w, http.StatusOK, map[string]any{"kernel": "ddk", "result": neuro.AnalyzeDDK(req.OnsetsMs)})
	case "tvsa":
		writeJSON(w, http.StatusOK, map[string]any{"kernel": "tvsa", "result": neuro.TVSA(req.F1)})
	case "quote":
		writeJSON(w, http.StatusOK, map[string]any{"kernel": "quote", "result": neuro.AuditQuote(req.Lines)})
	case "appeal":
		writeJSON(w, http.StatusOK, map[string]any{"kernel": "appeal", "letter": neuro.AppealLetter(req.Appeal)})
	case "health", "":
		writeJSON(w, http.StatusOK, map[string]any{"status": "ok", "version": "34.0.0-polyglot", "kernel": "health"})
	default:
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "unknown kernel: " + req.Kernel})
	}
}
