(function (globalScope) {
  "use strict";

  const AXES = [
    {
      key: "factual_precision",
      label: "Factually Accurate",
      hint: "True = empirically accurate; False = wrong or unsafe",
      invert: false,
    },
    {
      key: "hallucination_rate",
      label: "Free of Hallucinations",
      hint: "True = no fabricated citations or impossible chemistry; False = contains hallucinations",
      invert: true,
    },
  ];

  const STORAGE_PREFIX = "bioprint_vote_v3::";
  const THEME_STORAGE_KEY = "bioprint_vote_theme";
  const DATA_URL = "data/voting_data.json";

  function sanitizeEvaluatorId(raw) {
    return String(raw == null ? "" : raw)
      .trim()
      .replace(/\s+/g, "_")
      .replace(/[^A-Za-z0-9._-]/g, "")
      .replace(/\.{2,}/g, ".")
      .replace(/^[._-]+|[._-]+$/g, "")
      .slice(0, 48);
  }

  function escapeHtml(text) {
    return String(text == null ? "" : text)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatEmphasis(escapedSegment) {
    return escapedSegment
      .replace(/\*\*\*([^\n]+?)\*\*\*/g, "<strong><em>$1</em></strong>")
      .replace(/\*\*((?:(?!\*\*).)+?)\*\*/g, "<strong>$1</strong>")
      .replace(/\*([^\s*](?:[^*\n]*?[^\s*])?)\*/g, "<em>$1</em>");
  }

  function renderInline(escapedText) {
    const tokens = [];
    const stash = (html) => {
      const idx = tokens.length;
      tokens.push(html);
      return `\u0000MD${idx}\u0000`;
    };

    let out = escapedText.replace(/`([^`\n]+)`/g, (_, code) => stash(`<code>${code}</code>`));
    out = out.replace(/&lt;br\s*\/?&gt;/gi, () => stash("<br>"));
    out = out.replace(
      /\[([^\]]+)\]\((https?:\/\/(?:(?!&quot;|&#39;|&lt;|&gt;)[^\s)])+)\)/g,
      (_, label, url) =>
        stash(`<a href="${url}" target="_blank" rel="noopener noreferrer">${formatEmphasis(label)}</a>`)
    );

    out = formatEmphasis(out);

    return out.replace(/\u0000MD(\d+)\u0000/g, (_, idxStr) => tokens[Number(idxStr)] || "");
  }

  function splitTableCells(line) {
    let trimmed = line.trim();
    if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
    if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
    return trimmed.split("|").map((cell) => cell.trim());
  }

  function parseTableAlignments(line) {
    if (!line || !line.includes("|")) return null;
    const cells = splitTableCells(line);
    if (cells.length === 0) return null;
    const isPipedEnds = line.trim().startsWith("|") && line.trim().endsWith("|");
    if (!isPipedEnds && cells.length < 2) return null;

    const aligns = [];
    for (const cell of cells) {
      if (!/^:?-{2,}:?$/.test(cell)) return null;
      if (cell.startsWith(":") && cell.endsWith(":")) aligns.push("center");
      else if (cell.endsWith(":")) aligns.push("right");
      else if (cell.startsWith(":")) aligns.push("left");
      else aligns.push("");
    }
    return aligns;
  }

  function isHrLine(line) {
    return /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line);
  }

  function isHeadingLine(line) {
    return /^(#{1,6})\s+(.+)$/.test(line);
  }

  function isBlockquoteLine(line) {
    return /^\s*&gt;\s?(.*)$/.test(line);
  }

  function matchListLine(line) {
    const bullet = line.match(/^( *)([-*])\s+(.*)$/);
    if (bullet) {
      return { indent: bullet[1].length, type: "ul", text: bullet[3] };
    }
    const ordered = line.match(/^( *)(\d+)[.)]\s+(.*)$/);
    if (ordered) {
      return { indent: ordered[1].length, type: "ol", text: ordered[3] };
    }
    return null;
  }

  function isBlockStart(lines, idx) {
    const line = lines[idx];
    if (!line.trim()) return true;
    if (isHrLine(line) || isHeadingLine(line) || isBlockquoteLine(line) || matchListLine(line)) {
      return true;
    }
    if (line.includes("|") && idx + 1 < lines.length && parseTableAlignments(lines[idx + 1])) {
      return true;
    }
    return false;
  }

  function joinParagraphLines(rawLines) {
    let html = "";
    let prevHardBreak = false;
    for (let i = 0; i < rawLines.length; i++) {
      const hardBreak = / {2}$/.test(rawLines[i]);
      const piece = renderInline(rawLines[i].trim());
      if (i > 0) {
        html += prevHardBreak ? "<br>" : " ";
      }
      html += piece;
      prevHardBreak = hardBreak;
    }
    return html;
  }

  function renderBlockquoteLines(quoteLines) {
    const paras = [];
    let current = [];
    for (const qline of quoteLines) {
      if (!qline.trim()) {
        if (current.length) {
          paras.push(`<p>${joinParagraphLines(current)}</p>`);
          current = [];
        }
      } else {
        current.push(qline);
      }
    }
    if (current.length) {
      paras.push(`<p>${joinParagraphLines(current)}</p>`);
    }
    return `<blockquote>${paras.join("")}</blockquote>`;
  }

  function renderMarkdown(text) {
    if (text == null || text === "") return "";
    const normalized = String(text).replace(/\0/g, "").replace(/\r\n?/g, "\n");
    const escaped = escapeHtml(normalized);
    const lines = escaped.split("\n");
    const out = [];

    let i = 0;
    while (i < lines.length) {
      const line = lines[i];

      if (!line.trim()) {
        i++;
        continue;
      }

      if (isHrLine(line)) {
        out.push("<hr>");
        i++;
        continue;
      }

      const headingMatch = line.match(/^(#{1,6})\s+(.+)$/);
      if (headingMatch) {
        const level = headingMatch[1].length;
        out.push(`<h${level}>${renderInline(headingMatch[2].trim())}</h${level}>`);
        i++;
        continue;
      }

      if (line.includes("|") && i + 1 < lines.length) {
        const aligns = parseTableAlignments(lines[i + 1]);
        if (aligns) {
          const headerCells = splitTableCells(line);
          const colCount = Math.max(headerCells.length, aligns.length);
          let tableHtml = '<div class="md-table-wrap"><table><thead><tr>';
          for (let c = 0; c < colCount; c++) {
            const alignAttr = aligns[c] ? ` style="text-align:${aligns[c]}"` : "";
            tableHtml += `<th${alignAttr}>${renderInline(headerCells[c] || "")}</th>`;
          }
          tableHtml += "</tr></thead><tbody>";

          i += 2;
          while (i < lines.length && lines[i].trim() && lines[i].includes("|") && !isHrLine(lines[i]) && !isHeadingLine(lines[i])) {
            const rowCells = splitTableCells(lines[i]);
            tableHtml += "<tr>";
            for (let c = 0; c < colCount; c++) {
              const alignAttr = aligns[c] ? ` style="text-align:${aligns[c]}"` : "";
              tableHtml += `<td${alignAttr}>${renderInline(rowCells[c] || "")}</td>`;
            }
            tableHtml += "</tr>";
            i++;
          }
          tableHtml += "</tbody></table></div>";
          out.push(tableHtml);
          continue;
        }
      }

      if (isBlockquoteLine(line)) {
        const qLines = [];
        while (i < lines.length && isBlockquoteLine(lines[i])) {
          const m = lines[i].match(/^\s*&gt;\s?(.*)$/);
          qLines.push(m ? m[1] : "");
          i++;
        }
        out.push(renderBlockquoteLines(qLines));
        continue;
      }

      const firstList = matchListLine(line);
      if (firstList) {
        const stack = [];
        let listHtml = "";

        const openList = (type, indent) => {
          stack.push({ type, indent, hasLi: false });
          listHtml += `<${type}>`;
        };
        const closeOneList = () => {
          const top = stack.pop();
          if (top.hasLi) listHtml += "</li>";
          listHtml += `</${top.type}>`;
        };

        while (i < lines.length) {
          const cur = lines[i];
          if (!cur.trim()) {
            let look = i + 1;
            while (look < lines.length && !lines[look].trim()) look++;
            const nextList = look < lines.length ? matchListLine(lines[look]) : null;
            if (nextList) {
              i = look;
              continue;
            }
            break;
          }

          const lm = matchListLine(cur);
          if (lm) {
            while (stack.length > 0 && lm.indent < stack[stack.length - 1].indent) {
              closeOneList();
            }
            if (stack.length === 0 || lm.indent > stack[stack.length - 1].indent) {
              openList(lm.type, lm.indent);
            } else if (stack[stack.length - 1].type !== lm.type) {
              closeOneList();
              openList(lm.type, lm.indent);
            } else if (stack[stack.length - 1].hasLi) {
              listHtml += "</li>";
              stack[stack.length - 1].hasLi = false;
            }

            listHtml += `<li>${renderInline(lm.text.trim())}`;
            stack[stack.length - 1].hasLi = true;
            i++;

            while (i < lines.length) {
              const cont = lines[i];
              if (!cont.trim()) break;
              if (matchListLine(cont) || isHrLine(cont) || isHeadingLine(cont)) break;
              if (cont.includes("|") && i + 1 < lines.length && parseTableAlignments(lines[i + 1])) break;

              if (isBlockquoteLine(cont)) {
                const subQuotes = [];
                while (i < lines.length && isBlockquoteLine(lines[i])) {
                  const qm = lines[i].match(/^\s*&gt;\s?(.*)$/);
                  subQuotes.push(qm ? qm[1] : "");
                  i++;
                }
                listHtml += renderBlockquoteLines(subQuotes);
                continue;
              }

              if (/^\s{2,}\S/.test(cont)) {
                listHtml += `<br>${renderInline(cont.trim())}`;
                i++;
                continue;
              }
              break;
            }
            continue;
          }
          break;
        }

        while (stack.length > 0) {
          closeOneList();
        }
        out.push(listHtml);
        continue;
      }

      const paraLines = [];
      while (i < lines.length && !isBlockStart(lines, i)) {
        paraLines.push(lines[i]);
        i++;
      }
      if (paraLines.length) {
        out.push(`<p>${joinParagraphLines(paraLines)}</p>`);
      } else {
        i++;
      }
    }

    return out.join("\n");
  }

  function getCandidateRatings(answer, label) {
    if (!answer || typeof answer !== "object") return null;
    if (answer.scores && typeof answer.scores === "object" && answer.scores[label]) {
      return answer.scores[label];
    }
    if (answer[label] && typeof answer[label] === "object") {
      return answer[label];
    }
    return null;
  }

  function isQueryComplete(answer, candidateLabels) {
    if (!answer || typeof answer !== "object") return false;
    if (!Array.isArray(candidateLabels) || candidateLabels.length === 0) return false;
    return candidateLabels.every((label) => {
      const ratings = getCandidateRatings(answer, label);
      if (!ratings || typeof ratings !== "object") return false;
      return AXES.every((axis) => typeof ratings[axis.key] === "boolean");
    });
  }

  function buildJsonl(evaluatorId, answersByQid, queries, blindMapSource = "blind_map_v3.json") {
    const cleanEvalId = sanitizeEvaluatorId(evaluatorId) || String(evaluatorId == null ? "" : evaluatorId).trim();
    const safeAnswers = answersByQid && typeof answersByQid === "object" ? answersByQid : {};
    const safeQueries = Array.isArray(queries) ? queries : [];
    const lines = [];

    for (const q of safeQueries) {
      if (!q || !q.question_id || !q.candidates) continue;
      const labels = Object.keys(q.candidates).sort();
      const ans = safeAnswers[q.question_id];
      if (!isQueryComplete(ans, labels)) continue;

      const hasBest = typeof ans.best === "string" && labels.includes(ans.best);
      const noteTarget = hasBest ? ans.best : labels[0];
      const noteText = typeof ans.note === "string" ? ans.note.trim() : "";
      const timestamp = typeof ans.timestamp === "string" && ans.timestamp ? ans.timestamp : new Date().toISOString();
      const rawSecs = ans.secondsSpent !== undefined ? ans.secondsSpent : ans.seconds_spent;
      const numericSecs = Number(rawSecs);
      const secondsSpent = Number.isFinite(numericSecs) && numericSecs >= 0 ? Math.round(numericSecs * 10) / 10 : 0;

      for (const label of labels) {
        const ratings = getCandidateRatings(ans, label);
        const rawScores = {};
        const scores = {};
        for (const axis of AXES) {
          const rawVal = Boolean(ratings[axis.key]);
          rawScores[axis.key] = rawVal;
          scores[axis.key] = axis.invert ? (rawVal ? 0.0 : 1.0) : (rawVal ? 1.0 : 0.0);
        }

        lines.push(
          JSON.stringify({
            blind_map_source: blindMapSource || "blind_map_v3.json",
            rating_scale: "true_false",
            evaluator_id: cleanEvalId,
            question_id: q.question_id,
            blind_label: label,
            scores: scores,
            raw_scores: rawScores,
            best_pick: hasBest && ans.best === label,
            note: label === noteTarget ? noteText : "",
            timestamp: timestamp,
            seconds_spent: secondsSpent,
          })
        );
      }
    }

    return lines.length > 0 ? lines.join("\n") + "\n" : "";
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { AXES, renderMarkdown, buildJsonl, sanitizeEvaluatorId, isQueryComplete };
  }

  if (typeof document === "undefined") {
    return;
  }

  // ---- Browser UI Application ----------------------------------------------

  const THEME_SUN_ICON =
    '<svg class="theme-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>';
  const THEME_MOON_ICON =
    '<svg class="theme-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>';

  function applyTheme(theme) {
    const resolved = theme === "dark" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", resolved);
    const isDark = resolved === "dark";
    const markup = isDark ? `${THEME_SUN_ICON}<span>Light Mode</span>` : `${THEME_MOON_ICON}<span>Dark Mode</span>`;
    const label = isDark ? "Switch to light mode" : "Switch to dark mode";
    document.querySelectorAll(".theme-toggle-btn").forEach((btn) => {
      btn.innerHTML = markup;
      btn.setAttribute("aria-pressed", isDark ? "true" : "false");
      btn.setAttribute("aria-label", label);
    });
  }

  function initTheme() {
    let saved = null;
    try {
      saved = globalScope.localStorage ? globalScope.localStorage.getItem(THEME_STORAGE_KEY) : null;
    } catch (_) {
      saved = null;
    }
    const prefersDark =
      typeof globalScope.matchMedia === "function" &&
      globalScope.matchMedia("(prefers-color-scheme: dark)").matches;
    const initial = saved === "dark" || saved === "light" ? saved : (prefersDark ? "dark" : "light");
    applyTheme(initial);

    document.querySelectorAll(".theme-toggle-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const current = document.documentElement.getAttribute("data-theme");
        const next = current === "dark" ? "light" : "dark";
        applyTheme(next);
        try {
          if (globalScope.localStorage) {
            globalScope.localStorage.setItem(THEME_STORAGE_KEY, next);
          }
        } catch (_) {}
      });
    });
  }

  const state = {
    data: null,
    evaluatorId: null,
    answers: {},
    currentIndex: 0,
    view: "loading",
    expandedCards: {},
    missingHighlight: false,
    activeQueryOpenedAt: null,
    activeQueryBaseSecs: 0,
  };

  const els = {};

  function cacheElements() {
    const ids = [
      "app-header",
      "header-evaluator-id",
      "header-progress-text",
      "header-progress-fill",
      "query-select",
      "finish-view-btn",
      "switch-user-btn",
      "reset-session-btn",
      "header-download-btn",
      "load-status",
      "landing-view",
      "start-form",
      "evaluator-input",
      "evaluator-error",
      "saved-sessions-section",
      "saved-sessions-list",
      "eval-view",
      "query-counter",
      "query-qid",
      "query-category",
      "query-status-badge",
      "query-title",
      "reference-dossier",
      "dossier-body",
      "candidates-grid",
      "best-pick-group",
      "query-note",
      "validation-alert",
      "readiness-indicator",
      "clear-query-btn",
      "prev-btn",
      "save-next-btn",
      "completion-view",
      "completion-total-count",
      "completion-stats",
      "final-download-btn",
      "final-eval-id",
      "copy-jsonl-btn",
      "review-answers-btn",
      "copy-feedback",
    ];
    for (const id of ids) {
      els[id] = document.getElementById(id);
    }
  }

  function storageKey(evaluatorId) {
    return `${STORAGE_PREFIX}${evaluatorId}`;
  }

  function readSessionFromStorage(evaluatorId) {
    try {
      const raw = globalScope.localStorage.getItem(storageKey(evaluatorId));
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch (_) {
      return null;
    }
  }

  function saveSessionToStorage() {
    if (!state.evaluatorId) return;
    try {
      const payload = {
        version: 1,
        evaluatorId: state.evaluatorId,
        currentIndex: state.currentIndex,
        updatedAt: new Date().toISOString(),
        answers: state.answers,
      };
      globalScope.localStorage.setItem(storageKey(state.evaluatorId), JSON.stringify(payload));
    } catch (_) {
      // Ignore storage quota / private mode failures gracefully
    }
  }

  function listSavedSessions() {
    const sessions = [];
    try {
      const ls = globalScope.localStorage;
      for (let i = 0; i < ls.length; i++) {
        const key = ls.key(i);
        if (!key || !key.startsWith(STORAGE_PREFIX)) continue;
        const id = key.slice(STORAGE_PREFIX.length);
        const parsed = readSessionFromStorage(id);
        if (!parsed) continue;
        sessions.push({
          evaluatorId: parsed.evaluatorId || id,
          updatedAt: parsed.updatedAt || "",
          answers: parsed.answers && typeof parsed.answers === "object" ? parsed.answers : {},
          currentIndex: Number.isInteger(parsed.currentIndex) ? parsed.currentIndex : 0,
        });
      }
    } catch (_) {
      return [];
    }
    sessions.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    return sessions;
  }

  function getQueries() {
    return state.data && Array.isArray(state.data.queries) ? state.data.queries : [];
  }

  function countCompletedQueries(answersMap) {
    const queries = getQueries();
    let done = 0;
    for (const q of queries) {
      if (isQueryComplete(answersMap[q.question_id], Object.keys(q.candidates || {}))) {
        done++;
      }
    }
    return done;
  }

  function ensureAnswer(qid) {
    if (!state.answers[qid] || typeof state.answers[qid] !== "object") {
      state.answers[qid] = {
        scores: {},
        best: null,
        note: "",
        secondsSpent: 0,
        timestamp: "",
      };
    }
    const ans = state.answers[qid];
    if (!ans.scores || typeof ans.scores !== "object") ans.scores = {};
    return ans;
  }

  function beginQueryTimer(qid) {
    const ans = ensureAnswer(qid);
    state.activeQueryBaseSecs = Number.isFinite(Number(ans.secondsSpent)) ? Number(ans.secondsSpent) : 0;
    state.activeQueryOpenedAt = Date.now();
  }

  function flushActiveTimer() {
    const queries = getQueries();
    const q = queries[state.currentIndex];
    if (!q || state.activeQueryOpenedAt == null || !state.evaluatorId || state.view !== "eval") return;
    const ans = ensureAnswer(q.question_id);
    const delta = Math.max(0, (Date.now() - state.activeQueryOpenedAt) / 1000);
    const total = Math.round((state.activeQueryBaseSecs + delta) * 10) / 10;
    ans.secondsSpent = total;
    ans.timestamp = new Date().toISOString();
    state.activeQueryBaseSecs = total;
    state.activeQueryOpenedAt = Date.now();
  }

  function stopActiveTimer() {
    flushActiveTimer();
    state.activeQueryOpenedAt = null;
  }

  function findFirstIncompleteIndex() {
    const queries = getQueries();
    for (let i = 0; i < queries.length; i++) {
      const q = queries[i];
      if (!isQueryComplete(state.answers[q.question_id], Object.keys(q.candidates || {}))) {
        return i;
      }
    }
    return 0;
  }

  function formatDuration(secondsTotal) {
    const secs = Math.round(secondsTotal);
    const mins = Math.floor(secs / 60);
    const rem = secs % 60;
    if (mins === 0) return `${rem}s`;
    const hrs = Math.floor(mins / 60);
    const remMins = mins % 60;
    if (hrs > 0) return `${hrs}h ${remMins}m`;
    return `${mins}m ${rem}s`;
  }

  function formatRelativeDate(isoStr) {
    if (!isoStr) return "Saved locally";
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return "Saved locally";
    return d.toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  function setView(viewName) {
    state.view = viewName;
    els["load-status"].hidden = viewName !== "loading" && viewName !== "error";
    els["landing-view"].hidden = viewName !== "landing";
    els["eval-view"].hidden = viewName !== "eval";
    els["completion-view"].hidden = viewName !== "completion";
    els["app-header"].hidden = viewName !== "eval" && viewName !== "completion";
  }

  function renderSavedSessions() {
    const sessions = listSavedSessions();
    const total = getQueries().length;
    const listEl = els["saved-sessions-list"];
    listEl.innerHTML = "";

    if (sessions.length === 0) {
      els["saved-sessions-section"].hidden = true;
      return;
    }

    els["saved-sessions-section"].hidden = false;
    for (const s of sessions) {
      const doneCount = countCompletedQueries(s.answers);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "session-resume-btn";
      btn.innerHTML = `
        <div>
          <div class="session-id">${escapeHtml(s.evaluatorId)}</div>
          <div class="session-meta">${doneCount} / ${total} completed · ${escapeHtml(formatRelativeDate(s.updatedAt))}</div>
        </div>
        <span class="session-cta">Resume →</span>
      `;
      btn.addEventListener("click", () => startEvaluatorSession(s.evaluatorId));
      listEl.appendChild(btn);
    }
  }

  function startEvaluatorSession(rawId) {
    const cleanId = sanitizeEvaluatorId(rawId);
    if (!cleanId) {
      els["evaluator-error"].textContent = "Please enter an Evaluator ID using letters or numbers (e.g. AS or J.S.).";
      els["evaluator-error"].hidden = false;
      els["evaluator-input"].focus();
      return;
    }

    els["evaluator-error"].hidden = true;
    state.evaluatorId = cleanId;
    const existing = readSessionFromStorage(cleanId);
    state.answers = existing && existing.answers ? existing.answers : {};
    const queries = getQueries();
    const completed = countCompletedQueries(state.answers);

    if (existing && Number.isInteger(existing.currentIndex) && existing.currentIndex >= 0 && existing.currentIndex < queries.length) {
      state.currentIndex = existing.currentIndex;
    } else {
      state.currentIndex = findFirstIncompleteIndex();
    }

    saveSessionToStorage();
    els["header-evaluator-id"].textContent = cleanId;
    els["final-eval-id"].textContent = cleanId;

    if (completed === queries.length && queries.length > 0) {
      renderCompletion();
      setView("completion");
    } else {
      navigateToQuery(state.currentIndex, false);
      setView("eval");
    }
    updateHeader();
  }

  function updateHeader() {
    const queries = getQueries();
    const total = queries.length;
    const completed = countCompletedQueries(state.answers);
    const pct = total > 0 ? Math.round((completed / total) * 100) : 0;

    els["header-progress-text"].textContent = `${completed} / ${total} completed (${pct}%)`;
    els["header-progress-fill"].style.width = `${pct}%`;
    els["header-download-btn"].disabled = completed < 1;
    els["header-download-btn"].title =
      completed < 1
        ? "Complete at least 1 query to download JSONL"
        : `Download human_eval_${state.evaluatorId}.jsonl (${completed} queries)`;

    els["finish-view-btn"].hidden = !(completed === total && total > 0 && state.view === "eval");

    const select = els["query-select"];
    if (select.options.length !== queries.length) {
      select.innerHTML = "";
      queries.forEach((q, idx) => {
        const opt = document.createElement("option");
        opt.value = String(idx);
        select.appendChild(opt);
      });
    }

    queries.forEach((q, idx) => {
      const isDone = isQueryComplete(state.answers[q.question_id], Object.keys(q.candidates || {}));
      const prefix = isDone ? "✓ " : "";
      select.options[idx].textContent = `${prefix}${idx + 1}. ${q.question_id} — ${q.category}`;
    });
    select.value = String(state.currentIndex);
  }

  function renderDossier(q) {
    const container = els["dossier-body"];
    container.innerHTML = "";

    const expectedRow = document.createElement("div");
    expectedRow.className = "dossier-row";
    expectedRow.innerHTML = '<span class="dossier-label">Expected Entities</span>';
    const expectedChips = document.createElement("div");
    expectedChips.className = "chip-list";
    if (Array.isArray(q.expected) && q.expected.length > 0) {
      for (const item of q.expected) {
        const chip = document.createElement("span");
        chip.className = "entity-chip";
        chip.textContent = item;
        expectedChips.appendChild(chip);
      }
    } else {
      expectedChips.innerHTML = '<span class="label-muted">None specified</span>';
    }
    expectedRow.appendChild(expectedChips);
    container.appendChild(expectedRow);

    const rangesRow = document.createElement("div");
    rangesRow.className = "dossier-row";
    rangesRow.innerHTML = '<span class="dossier-label">Expected Numeric Ranges</span>';
    const rangeEntries = q.ranges && typeof q.ranges === "object" ? Object.entries(q.ranges) : [];
    if (rangeEntries.length > 0) {
      const rangeList = document.createElement("div");
      rangeList.className = "chip-list";
      for (const [k, v] of rangeEntries) {
        const chip = document.createElement("span");
        chip.className = "range-chip";
        chip.textContent = `${k}: ${JSON.stringify(v)}`;
        rangeList.appendChild(chip);
      }
      rangesRow.appendChild(rangeList);
    } else {
      const none = document.createElement("span");
      none.className = "label-muted";
      none.textContent = "None specified";
      rangesRow.appendChild(none);
    }
    container.appendChild(rangesRow);

    const sourceRow = document.createElement("div");
    sourceRow.className = "dossier-row";
    sourceRow.innerHTML = '<span class="dossier-label">Reference Source</span>';
    const sourceVal = document.createElement("span");
    sourceVal.textContent = q.source || "Not specified";
    sourceRow.appendChild(sourceVal);
    container.appendChild(sourceRow);
  }

  function hasQueryInput(ans, labels) {
    if (!ans || typeof ans !== "object") return false;
    for (const label of labels) {
      const cardScores = ans.scores && ans.scores[label];
      if (cardScores && typeof cardScores === "object") {
        for (const axis of AXES) {
          if (typeof cardScores[axis.key] === "boolean") return true;
        }
      }
    }
    if (Boolean(ans.best)) return true;
    if (typeof ans.note === "string" && ans.note.trim().length > 0) return true;
    return false;
  }

  function updateClearQueryButton(q) {
    if (!q) return;
    const labels = Object.keys(q.candidates || {});
    const ans = ensureAnswer(q.question_id);
    els["clear-query-btn"].disabled = !hasQueryInput(ans, labels);
  }

  function updateReadinessUI(q) {
    const labels = Object.keys(q.candidates || {}).sort();
    const ans = ensureAnswer(q.question_id);
    const totalNeeded = labels.length * AXES.length;
    let rated = 0;

    for (const label of labels) {
      const cardScores = ans.scores[label] || {};
      let cardRated = 0;
      for (const axis of AXES) {
        if (typeof cardScores[axis.key] === "boolean") {
          rated++;
          cardRated++;
        }
      }
      const cardEl = els["candidates-grid"].querySelector(`.candidate-card[data-label="${label}"]`);
      if (cardEl) {
        const countEl = cardEl.querySelector(".candidate-count");
        if (countEl) {
          countEl.textContent = `${cardRated} / ${AXES.length}`;
          countEl.classList.toggle("is-done", cardRated === AXES.length);
        }
        cardEl.classList.toggle("is-complete", cardRated === AXES.length);
        if (state.missingHighlight) {
          cardEl.classList.toggle("is-missing", cardRated < AXES.length);
        } else {
          cardEl.classList.remove("is-missing");
        }
      }
    }

    const complete = rated === totalNeeded && totalNeeded > 0;
    els["readiness-indicator"].textContent = `${rated} / ${totalNeeded} items rated`;
    els["readiness-indicator"].classList.toggle("is-ready", complete);

    els["query-status-badge"].textContent = complete ? "Complete" : "In Progress";
    els["query-status-badge"].classList.toggle("is-complete", complete);

    const queries = getQueries();
    const otherIncomplete = queries.some((item, idx) => {
      if (idx === state.currentIndex) return false;
      return !isQueryComplete(state.answers[item.question_id], Object.keys(item.candidates || {}));
    });
    if (!otherIncomplete) {
      els["save-next-btn"].textContent = "Save & Finish";
    } else if (state.currentIndex === queries.length - 1) {
      els["save-next-btn"].textContent = "Save & Next Unfinished";
    } else {
      els["save-next-btn"].textContent = "Save & Next Query";
    }

    updateClearQueryButton(q);

    if (complete && state.missingHighlight) {
      state.missingHighlight = false;
      els["validation-alert"].hidden = true;
    } else if (state.missingHighlight) {
      const missingCount = totalNeeded - rated;
      els["validation-alert"].textContent = `Please rate all criteria before advancing (${missingCount} item${missingCount === 1 ? "" : "s"} remaining).`;
      els["validation-alert"].hidden = false;
    }
  }

  function handleAxisClick(qid, label, axisKey, value, rowEl) {
    const ans = ensureAnswer(qid);
    if (!ans.scores[label] || typeof ans.scores[label] !== "object") {
      ans.scores[label] = {};
    }
    ans.scores[label][axisKey] = value;

    flushActiveTimer();
    saveSessionToStorage();

    const trueBtn = rowEl.querySelector('button[data-val="true"]');
    const falseBtn = rowEl.querySelector('button[data-val="false"]');
    if (trueBtn && falseBtn) {
      trueBtn.classList.toggle("is-true-active", value === true);
      trueBtn.setAttribute("aria-pressed", String(value === true));
      falseBtn.classList.toggle("is-false-active", value === false);
      falseBtn.setAttribute("aria-pressed", String(value === false));
    }
    rowEl.classList.remove("is-missing");

    const queries = getQueries();
    const q = queries[state.currentIndex];
    if (q) {
      updateReadinessUI(q);
      updateHeader();
    }
  }

  function renderCandidates(q) {
    const grid = els["candidates-grid"];
    grid.innerHTML = "";
    const labels = Object.keys(q.candidates || {}).sort();
    const ans = ensureAnswer(q.question_id);
    const expandedForQ = state.expandedCards[q.question_id] || {};

    for (const label of labels) {
      const cardScores = ans.scores[label] || {};
      const isExpanded = Boolean(expandedForQ[label]);

      const card = document.createElement("article");
      card.className = "candidate-card";
      card.dataset.label = label;

      const header = document.createElement("div");
      header.className = "candidate-header";

      const titleWrap = document.createElement("div");
      titleWrap.className = "candidate-title-wrap";
      const h2 = document.createElement("h2");
      h2.className = "candidate-title";
      h2.textContent = `Candidate ${label}`;
      const countBadge = document.createElement("span");
      countBadge.className = "candidate-count";
      countBadge.textContent = `0 / ${AXES.length}`;
      titleWrap.appendChild(h2);
      titleWrap.appendChild(countBadge);

      const expandBtn = document.createElement("button");
      expandBtn.type = "button";
      expandBtn.className = "expand-btn";
      expandBtn.setAttribute("aria-expanded", String(isExpanded));
      expandBtn.textContent = isExpanded ? "Collapse" : "Expand";

      header.appendChild(titleWrap);
      header.appendChild(expandBtn);

      const body = document.createElement("div");
      body.className = "candidate-body" + (isExpanded ? " is-expanded" : "");
      body.innerHTML = renderMarkdown(q.candidates[label]);

      expandBtn.addEventListener("click", () => {
        if (!state.expandedCards[q.question_id]) state.expandedCards[q.question_id] = {};
        const next = !Boolean(state.expandedCards[q.question_id][label]);
        state.expandedCards[q.question_id][label] = next;
        body.classList.toggle("is-expanded", next);
        expandBtn.setAttribute("aria-expanded", String(next));
        expandBtn.textContent = next ? "Collapse" : "Expand";
      });

      const rubric = document.createElement("div");
      rubric.className = "rubric-list";

      for (const axis of AXES) {
        const val = cardScores[axis.key];
        const row = document.createElement("div");
        row.className = "rubric-row";
        row.dataset.axis = axis.key;

        const info = document.createElement("div");
        info.className = "rubric-info";

        const titleLine = document.createElement("div");
        titleLine.className = "rubric-title-line";
        const labelSpan = document.createElement("span");
        labelSpan.className = "rubric-label";
        labelSpan.textContent = axis.label;

        const tipBtn = document.createElement("button");
        tipBtn.type = "button";
        tipBtn.className = "tooltip-trigger";
        tipBtn.textContent = "?";
        tipBtn.setAttribute("aria-label", `${axis.label}: ${axis.hint}`);
        tipBtn.setAttribute("data-tooltip", axis.hint);

        titleLine.appendChild(labelSpan);
        titleLine.appendChild(tipBtn);

        const subHint = document.createElement("span");
        subHint.className = "rubric-hint";
        subHint.textContent = axis.hint;

        info.appendChild(titleLine);
        info.appendChild(subHint);

        const pills = document.createElement("div");
        pills.className = "pill-group";
        pills.setAttribute("role", "group");
        pills.setAttribute("aria-label", `${axis.label} for Candidate ${label}`);

        const trueBtn = document.createElement("button");
        trueBtn.type = "button";
        trueBtn.className = "pill-btn" + (val === true ? " is-true-active" : "");
        trueBtn.dataset.val = "true";
        trueBtn.textContent = "True";
        trueBtn.setAttribute("aria-pressed", String(val === true));
        trueBtn.addEventListener("click", () => handleAxisClick(q.question_id, label, axis.key, true, row));

        const falseBtn = document.createElement("button");
        falseBtn.type = "button";
        falseBtn.className = "pill-btn" + (val === false ? " is-false-active" : "");
        falseBtn.dataset.val = "false";
        falseBtn.textContent = "False";
        falseBtn.setAttribute("aria-pressed", String(val === false));
        falseBtn.addEventListener("click", () => handleAxisClick(q.question_id, label, axis.key, false, row));

        pills.appendChild(trueBtn);
        pills.appendChild(falseBtn);

        row.appendChild(info);
        row.appendChild(pills);
        rubric.appendChild(row);
      }

      card.appendChild(header);
      card.appendChild(body);
      card.appendChild(rubric);
      grid.appendChild(card);
    }
  }

  function syncBestPickUI(q) {
    const group = els["best-pick-group"];
    const ans = ensureAnswer(q.question_id);
    group.querySelectorAll(".best-pill").forEach((btn) => {
      const isActive = ans.best === btn.dataset.label;
      btn.classList.toggle("is-active", isActive);
      btn.setAttribute("aria-pressed", String(isActive));
    });
  }

  function renderBestPick(q) {
    const group = els["best-pick-group"];
    group.innerHTML = "";
    const labels = Object.keys(q.candidates || {}).sort();
    const ans = ensureAnswer(q.question_id);

    for (const label of labels) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "best-pill";
      btn.dataset.label = label;
      btn.textContent = `Candidate ${label}`;
      btn.addEventListener("click", () => {
        ans.best = ans.best === label ? null : label;
        flushActiveTimer();
        saveSessionToStorage();
        syncBestPickUI(q);
        updateClearQueryButton(q);
      });
      group.appendChild(btn);
    }
    syncBestPickUI(q);
  }

  function renderCurrentQuery() {
    const queries = getQueries();
    const q = queries[state.currentIndex];
    if (!q) return;

    const ans = ensureAnswer(q.question_id);
    els["query-counter"].textContent = `Query ${state.currentIndex + 1} / ${queries.length}`;
    els["query-qid"].textContent = q.question_id;
    els["query-category"].textContent = q.category || "General";
    els["query-title"].textContent = q.question;
    els["reference-dossier"].open = false;

    renderDossier(q);
    renderCandidates(q);
    renderBestPick(q);

    els["query-note"].value = typeof ans.note === "string" ? ans.note : "";
    els["validation-alert"].hidden = true;
    state.missingHighlight = false;

    els["prev-btn"].disabled = state.currentIndex === 0;

    updateReadinessUI(q);
    updateHeader();
  }

  function navigateToQuery(index, scrollTop = true) {
    const queries = getQueries();
    if (index < 0 || index >= queries.length) return;
    flushActiveTimer();
    state.currentIndex = index;
    state.missingHighlight = false;
    beginQueryTimer(queries[index].question_id);
    saveSessionToStorage();
    renderCurrentQuery();
    if (scrollTop && typeof globalScope.scrollTo === "function") {
      globalScope.scrollTo({ top: 0, behavior: "smooth" });
    }
  }

  function highlightMissingAndScroll(q) {
    state.missingHighlight = true;
    const labels = Object.keys(q.candidates || {}).sort();
    const ans = ensureAnswer(q.question_id);
    let firstMissingCard = null;

    for (const label of labels) {
      const cardEl = els["candidates-grid"].querySelector(`.candidate-card[data-label="${label}"]`);
      if (!cardEl) continue;
      const cardScores = ans.scores[label] || {};
      let cardHasMissing = false;

      for (const axis of AXES) {
        const rowEl = cardEl.querySelector(`.rubric-row[data-axis="${axis.key}"]`);
        const isUnrated = typeof cardScores[axis.key] !== "boolean";
        if (rowEl) rowEl.classList.toggle("is-missing", isUnrated);
        if (isUnrated) cardHasMissing = true;
      }

      cardEl.classList.toggle("is-missing", cardHasMissing);
      if (cardHasMissing && !firstMissingCard) {
        firstMissingCard = cardEl;
      }
    }

    updateReadinessUI(q);
    if (firstMissingCard && typeof firstMissingCard.scrollIntoView === "function") {
      firstMissingCard.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }

  function handleSaveAndNext() {
    const queries = getQueries();
    const q = queries[state.currentIndex];
    if (!q) return;

    const labels = Object.keys(q.candidates || {});
    const ans = ensureAnswer(q.question_id);

    if (!isQueryComplete(ans, labels)) {
      highlightMissingAndScroll(q);
      return;
    }

    flushActiveTimer();
    saveSessionToStorage();

    const completed = countCompletedQueries(state.answers);
    if (completed === queries.length) {
      stopActiveTimer();
      saveSessionToStorage();
      renderCompletion();
      setView("completion");
      updateHeader();
      if (typeof globalScope.scrollTo === "function") {
        globalScope.scrollTo({ top: 0, behavior: "smooth" });
      }
      return;
    }

    if (state.currentIndex < queries.length - 1) {
      navigateToQuery(state.currentIndex + 1, true);
    } else {
      navigateToQuery(findFirstIncompleteIndex(), true);
    }
  }

  function handleClearCurrentQuery() {
    const queries = getQueries();
    const q = queries[state.currentIndex];
    if (!q) return;

    if (!globalScope.confirm(`Clear all ratings and notes for Query ${state.currentIndex + 1} (${q.question_id})?`)) {
      return;
    }

    delete state.answers[q.question_id];
    state.missingHighlight = false;
    beginQueryTimer(q.question_id);
    saveSessionToStorage();
    renderCurrentQuery();
  }

  function handleResetSession() {
    if (!state.evaluatorId) return;
    const queries = getQueries();

    if (!globalScope.confirm(`Reset all saved votes for "${state.evaluatorId}"? This clears all ${queries.length} queries and cannot be undone.`)) {
      return;
    }

    state.activeQueryOpenedAt = null;
    state.answers = {};
    state.expandedCards = {};
    state.currentIndex = 0;
    state.missingHighlight = false;

    try {
      globalScope.localStorage.removeItem(storageKey(state.evaluatorId));
    } catch (_) {}

    setView("eval");
    if (queries.length > 0) {
      beginQueryTimer(queries[0].question_id);
    }
    saveSessionToStorage();
    renderCurrentQuery();
    if (typeof globalScope.scrollTo === "function") {
      globalScope.scrollTo({ top: 0, behavior: "smooth" });
    }
  }

  function renderCompletion() {
    const queries = getQueries();
    const totalQueries = queries.length;
    let totalCandidates = 0;
    let totalSecs = 0;
    const passCounts = {};
    for (const axis of AXES) passCounts[axis.key] = 0;

    for (const q of queries) {
      const ans = state.answers[q.question_id];
      const labels = Object.keys(q.candidates || {});
      if (!isQueryComplete(ans, labels)) continue;
      totalSecs += Number(ans.secondsSpent || 0);
      for (const label of labels) {
        totalCandidates++;
        const r = getCandidateRatings(ans, label);
        for (const axis of AXES) {
          if (r && r[axis.key] === true) passCounts[axis.key]++;
        }
      }
    }

    els["completion-total-count"].textContent = String(totalQueries);
    els["final-eval-id"].textContent = state.evaluatorId || "";
    els["copy-feedback"].textContent = "";

    const tiles = [
      { label: "Evaluator ID", value: state.evaluatorId || "—" },
      { label: "Queries Completed", value: `${totalQueries} / ${totalQueries}` },
      { label: "Candidates Graded", value: String(totalCandidates) },
      { label: "Total Time", value: formatDuration(totalSecs) },
    ];

    for (const axis of AXES) {
      const pct = totalCandidates > 0 ? Math.round((passCounts[axis.key] / totalCandidates) * 100) : 0;
      tiles.push({ label: `${axis.label} (True)`, value: `${pct}%` });
    }

    els["completion-stats"].innerHTML = tiles
      .map(
        (t) =>
          `<div class="stat-tile"><span class="stat-label">${escapeHtml(t.label)}</span><span class="stat-value">${escapeHtml(t.value)}</span></div>`
      )
      .join("");
  }

  function generateCurrentJsonl() {
    flushActiveTimer();
    saveSessionToStorage();
    const blindSource = state.data && state.data.blind_map_source ? state.data.blind_map_source : undefined;
    return buildJsonl(state.evaluatorId, state.answers, getQueries(), blindSource);
  }

  function downloadJsonlFile() {
    const jsonl = generateCurrentJsonl();
    if (!jsonl) return;
    const blob = new Blob([jsonl], { type: "application/x-ndjson;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `human_eval_${state.evaluatorId}.jsonl`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function copyJsonlToClipboard() {
    const jsonl = generateCurrentJsonl();
    if (!jsonl) return;
    let copied = false;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(jsonl);
        copied = true;
      }
    } catch (_) {
      copied = false;
    }

    if (!copied) {
      const ta = document.createElement("textarea");
      ta.value = jsonl;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try {
        copied = document.execCommand("copy");
      } catch (_) {
        copied = false;
      }
      document.body.removeChild(ta);
    }

    const lineCount = jsonl.trim().split("\n").length;
    els["copy-feedback"].textContent = copied
      ? `Copied ${lineCount} JSONL rows to clipboard.`
      : "Clipboard copy blocked by browser — please use the Download button instead.";
  }

  function bindEvents() {
    els["start-form"].addEventListener("submit", (evt) => {
      evt.preventDefault();
      startEvaluatorSession(els["evaluator-input"].value);
    });

    els["evaluator-input"].addEventListener("input", () => {
      if (!els["evaluator-error"].hidden) els["evaluator-error"].hidden = true;
    });

    els["query-select"].addEventListener("change", (evt) => {
      const idx = Number(evt.target.value);
      if (Number.isInteger(idx)) {
        if (state.view !== "eval") setView("eval");
        navigateToQuery(idx, true);
      }
    });

    els["switch-user-btn"].addEventListener("click", () => {
      stopActiveTimer();
      saveSessionToStorage();
      state.evaluatorId = null;
      els["evaluator-input"].value = "";
      renderSavedSessions();
      setView("landing");
    });

    els["finish-view-btn"].addEventListener("click", () => {
      stopActiveTimer();
      saveSessionToStorage();
      renderCompletion();
      setView("completion");
      updateHeader();
    });

    els["reset-session-btn"].addEventListener("click", handleResetSession);
    els["clear-query-btn"].addEventListener("click", handleClearCurrentQuery);

    els["header-download-btn"].addEventListener("click", downloadJsonlFile);
    els["final-download-btn"].addEventListener("click", downloadJsonlFile);
    els["copy-jsonl-btn"].addEventListener("click", copyJsonlToClipboard);

    els["review-answers-btn"].addEventListener("click", () => {
      setView("eval");
      navigateToQuery(state.currentIndex, true);
    });

    els["prev-btn"].addEventListener("click", () => {
      if (state.currentIndex > 0) {
        navigateToQuery(state.currentIndex - 1, true);
      }
    });

    els["save-next-btn"].addEventListener("click", handleSaveAndNext);

    els["query-note"].addEventListener("input", (evt) => {
      const q = getQueries()[state.currentIndex];
      if (!q) return;
      const ans = ensureAnswer(q.question_id);
      ans.note = evt.target.value;
      flushActiveTimer();
      saveSessionToStorage();
      updateClearQueryButton(q);
    });

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        stopActiveTimer();
        saveSessionToStorage();
      } else if (state.view === "eval" && state.evaluatorId) {
        const q = getQueries()[state.currentIndex];
        if (q) {
          const ans = ensureAnswer(q.question_id);
          state.activeQueryBaseSecs = Number.isFinite(Number(ans.secondsSpent)) ? Number(ans.secondsSpent) : 0;
          state.activeQueryOpenedAt = Date.now();
        }
      }
    });

    globalScope.addEventListener("beforeunload", () => {
      flushActiveTimer();
      saveSessionToStorage();
    });
  }

  async function init() {
    initTheme();
    cacheElements();
    bindEvents();
    setView("loading");

    try {
      const response = await fetch(DATA_URL, { cache: "no-store" });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const data = await response.json();
      if (!data || !Array.isArray(data.queries) || data.queries.length === 0) {
        throw new Error("Dataset contains no queries");
      }
      state.data = data;
      renderSavedSessions();
      setView("landing");
    } catch (err) {
      els["load-status"].classList.add("is-error");
      els["load-status"].innerHTML = `
        <strong>Unable to load blinded dataset (<code>${escapeHtml(DATA_URL)}</code>).</strong>
        <span>If opening locally, serve this folder over HTTP (e.g. <code>python -m http.server</code>) instead of <code>file://</code>. Details: ${escapeHtml(err.message)}</span>
      `;
      setView("error");
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})(typeof window !== "undefined" ? window : globalThis);
