# BioPrint-KAG Blinded Human Evaluation UI

Standalone static web application for blinded True/False human evaluation of BioPrint-KAG candidate bioprinting protocols.

## Purpose

- Presents 30 stratified holdout queries from BioPrint-KAG v3 Experiment 1 (`data/voting_data.json`, mapped via `blind_map_v3.json`), each with blinded candidate responses (`A`-`E`) and a collapsible reference dossier.
- Collects 2 binary True/False ratings per candidate (`Factually Accurate` and `Free of Hallucinations`), plus an optional overall pick and short note.
- Auto-saves progress to browser `localStorage` (`bioprint_vote_v3::<evaluator_id>`) on every click and exports `human_eval_<ID>.jsonl` matching the schema consumed by `analyze_results.py`.
- Zero build step and zero external CDN dependencies; blinding is preserved client-side because only `data/voting_data.json` is served.

## Local Preview

Because browsers restrict `fetch()` on `file://` URLs, serve the folder over HTTP:

```bash
python -m http.server 8080
```

Then open `http://localhost:8080`.

## One-Click Vercel Deployment

1. Import the `DSeahYS/Temp-vote` repository in Vercel.
2. Set **Framework Preset** to `Other`.
3. Set **Output Directory** to `.` (leave **Build Command** empty).
4. Deploy. `vercel.json` enables `cleanUrls`.

## Ingesting Results into `5. Combined/`

1. After completing all 30 queries (or saving a partial session), click **Download `human_eval_<ID>.jsonl`**.
2. Copy the downloaded `human_eval_<ID>.jsonl` file into the `5. Combined/` directory alongside `analyze_results.py`.
3. Run the analysis pipeline from `5. Combined/`:

```bash
python analyze_results.py holdout_hybrid_benchmark_results_v3.json --out stats_report_v3.md
```

`analyze_results.py` automatically detects all `human_eval_*.jsonl` files in `5. Combined/` (once a file contains at least 50 candidate rows, i.e. 10+ queries) and computes Human-vs-Panel correlation (`Pearson r`, `Spearman rho`, `ICC(2,1)`, and `MAD`).
