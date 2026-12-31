/* =========================================================================
 * Attendance & Feedback Rating Merger (100% Client-Side)
 * - Keeps Attendance Sheet rows in their EXACT original order
 * - Supports .xlsx / .xls (via SheetJS CDN), .csv, and Excel/Sheets paste (TSV)
 * - Auto-detects ID/Roll No/Email/Phone/Name match columns & rating columns
 * - Formats ratings cleanly (e.g. 4/5) with one-click Copy Rating Column
 * ========================================================================= */

(function () {
  'use strict';

  const state = {
    attendance: { headers: [], rows: [], metaLines: [], collegeName: '', fileName: '' },
    feedback: { headers: [], rows: [], metaLines: [], collegeName: '', fileName: '' },
    merged: [], // [{ attRow, rawFeedback, ratingFormatted, ratingNum, status, matchVia, manualOverride }]
    filter: 'all'
  };

  /* ---------- Normalization & Parsing Helpers ---------- */

  function normKey(val) {
    return String(val ?? '')
      .toLowerCase()
      .replace(/^\s*(mr|mrs|ms|miss|dr|prof)\.?\s+/i, '')
      .replace(/[^a-z0-9]/g, '');
  }

  function normEmail(val) {
    const s = String(val ?? '').trim().toLowerCase();
    return s.includes('@') ? s : '';
  }

  function normPhone(val) {
    const digits = String(val ?? '').replace(/\D/g, '');
    return digits.length >= 10 ? digits.slice(-10) : '';
  }

  function detectDelimiter(text) {
    const sampleLines = text.split(/\r?\n/).filter(l => l.trim().length > 0).slice(0, 25);
    let tabs = 0, commas = 0, semis = 0;
    sampleLines.forEach(line => {
      tabs += (line.match(/\t/g) || []).length;
      commas += (line.match(/,/g) || []).length;
      semis += (line.match(/;/g) || []).length;
    });
    if (tabs > 0 && tabs >= commas) return '\t';
    if (semis > commas && semis > 0) return ';';
    return ',';
  }

  function extractTableFromLines(allLines) {
    if (!allLines.length) return { headers: [], rows: [], metaLines: [], collegeName: '' };

    // Remove trailing completely empty lines
    let endIdx = allLines.length;
    while (endIdx > 0 && !allLines[endIdx - 1].some(c => String(c ?? '').trim() !== '')) endIdx--;
    const lines = allLines.slice(0, endIdx);
    if (!lines.length) return { headers: [], rows: [], metaLines: [], collegeName: '' };

    let headerIdx = -1;

    // 1. TASK Attendance Portal format: header row comes right after an "ATTENDANCE" marker row
    const attMarkerIdx = lines.findIndex(r => {
      const nonEmpty = r.filter(c => String(c ?? '').trim() !== '');
      return nonEmpty.length === 1 && /^attendance$/i.test(String(nonEmpty[0]).trim());
    });
    if (attMarkerIdx !== -1) {
      for (let i = attMarkerIdx + 1; i < lines.length; i++) {
        if (lines[i].some(c => String(c ?? '').trim() !== '')) {
          headerIdx = i;
          break;
        }
      }
    }

    // 2. General fallback: find first row with >= 3 non-empty cells that looks like a table header
    if (headerIdx === -1) {
      const headerKeyword = /name|roll|reg(istration)?|task\s*id|student|branch|email|phone|timestamp|rating|feedback|college|year|attendance/i;
      const hit = lines.findIndex(r => {
        const nonEmpty = r.filter(c => String(c ?? '').trim() !== '');
        return nonEmpty.length >= 3 && nonEmpty.some(c => headerKeyword.test(String(c)));
      });
      if (hit !== -1) headerIdx = hit;
    }

    // 3. Final fallback: first non-empty row
    if (headerIdx === -1) {
      headerIdx = lines.findIndex(r => r.some(c => String(c ?? '').trim() !== ''));
    }

    if (headerIdx === -1) return { headers: [], rows: [], metaLines: [], collegeName: '' };

    const metaLines = headerIdx > 0 ? lines.slice(0, headerIdx) : [];
    let collegeName = '';
    metaLines.forEach(r => {
      if (/^college$/i.test(String(r[0] ?? '').trim()) && String(r[1] ?? '').trim()) {
        collegeName = String(r[1]).trim();
      }
    });

    const rawHeaders = lines[headerIdx];
    const headers = rawHeaders.map((h, i) => (String(h ?? '').trim() || `Column ${i + 1}`));
    const rows = lines.slice(headerIdx + 1)
      .filter(cols => cols.some(c => String(c ?? '').trim() !== ''))
      .map(cols => {
        const obj = {};
        headers.forEach((h, i) => {
          obj[h] = cols[i] !== undefined && cols[i] !== null ? String(cols[i]).trim() : '';
        });
        return obj;
      });

    return { headers, rows, metaLines, collegeName };
  }

  function parseDelimitedText(rawText) {
    const text = String(rawText || '').replace(/^\uFEFF/, '');
    if (!text.trim()) return { headers: [], rows: [], metaLines: [], collegeName: '' };

    const delim = detectDelimiter(text);
    const lines = [];
    let row = [];
    let cell = '';
    let inQuotes = false;

    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      const next = text[i + 1];
      if (inQuotes) {
        if (ch === '"' && next === '"') {
          cell += '"';
          i++;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          cell += ch;
        }
      } else {
        if (ch === '"' && cell.trim() === '') {
          inQuotes = true;
        } else if (ch === delim) {
          row.push(cell.trim());
          cell = '';
        } else if (ch === '\r' && next === '\n') {
          row.push(cell.trim());
          lines.push(row);
          row = [];
          cell = '';
          i++;
        } else if (ch === '\n' || ch === '\r') {
          row.push(cell.trim());
          lines.push(row);
          row = [];
          cell = '';
        } else {
          cell += ch;
        }
      }
    }
    row.push(cell.trim());
    lines.push(row);

    return extractTableFromLines(lines);
  }

  function parseFile(file) {
    return new Promise((resolve, reject) => {
      const ext = (file.name.split('.').pop() || '').toLowerCase();
      if (ext === 'csv' || ext === 'tsv' || ext === 'txt') {
        const reader = new FileReader();
        reader.onload = e => resolve(parseDelimitedText(e.target.result));
        reader.onerror = () => reject(new Error('Could not read the text/CSV file.'));
        reader.readAsText(file);
        return;
      }

      if (ext === 'xlsx' || ext === 'xls' || ext === 'ods') {
        if (typeof XLSX === 'undefined') {
          reject(new Error('Excel parser library is not loaded (check internet connection), or save/copy the sheet as CSV / paste it directly.'));
          return;
        }
        const reader = new FileReader();
        reader.onload = e => {
          try {
            const data = new Uint8Array(e.target.result);
            const wb = XLSX.read(data, { type: 'array' });
            const firstSheet = wb.SheetNames[0];
            const ws = wb.Sheets[firstSheet];
            const aoa = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: false });
            resolve(extractTableFromLines(aoa));
          } catch (err) {
            reject(new Error('Could not parse Excel file: ' + err.message));
          }
        };
        reader.onerror = () => reject(new Error('Could not read the Excel file.'));
        reader.readAsArrayBuffer(file);
        return;
      }

      reject(new Error('Unsupported file format. Please upload .xlsx, .xls, .csv, or paste from Excel/Google Sheets.'));
    });
  }

  /* ---------- Smart Column Auto-Detection ---------- */

  function findBestHeader(headers, patterns) {
    for (const pat of patterns) {
      const hit = headers.find(h => pat.test(h));
      if (hit) return hit;
    }
    return '';
  }

  function detectMatchColumns() {
    const attHeaders = state.attendance.headers;
    const fbHeaders = state.feedback.headers;

    const idPatterns = [/task\s*reg/i, /task\s*user/i, /reg(istration)?\s*(no|num|id)/i, /user\s*id/i, /hall\s*ticket/i, /ht\s*no/i, /roll/i, /student\s*id/i, /\bid\b/i];
    const emailPatterns = [/e-?mail/i];
    const phonePatterns = [/phone/i, /mobile/i, /contact/i, /whatsapp/i];
    const namePatterns = [/student\s*name/i, /full\s*name/i, /participant/i, /candidate/i, /\bname\b/i];

    // Prefer a pair that exists in BOTH sheets
    for (const group of [idPatterns, emailPatterns, phonePatterns, namePatterns]) {
      const a = findBestHeader(attHeaders, group);
      const b = findBestHeader(fbHeaders, group);
      if (a && b) return { attCol: a, fbCol: b };
    }
    return {
      attCol: findBestHeader(attHeaders, [...idPatterns, ...namePatterns, ...emailPatterns]) || attHeaders[0] || '',
      fbCol: findBestHeader(fbHeaders, [...idPatterns, ...namePatterns, ...emailPatterns]) || fbHeaders[0] || ''
    };
  }

  function detectRatingColumns(fbHeaders, fbRows) {
    const excludePattern = /\b(timestamp|date|time|commencement|completion|s\.?\s*no\.?|sr\.?\s*no\.?|roll|hall\s*ticket|ht\s*no|reg(istration)?|user\s*id|student\s*id|id|e-?mail|phone|mobile|contact|whatsapp|full\s*name|student\s*name|participant|candidate|institution|college|department|dept|branch|year|graduation|sem|semester|section|gender|age|pin|district|city|address|trainer|instructor|program|course\s*title|comment|recommendation|suggestion|remark|note)\b/i;
    const includePattern = /rat(ing|e)|score|star|out\s*of\s*\d+|experience|satisf|content|organization|clarity|delivery|instructional|expertise|engagement|interaction|knowledge|communicat|practical|useful|quality|overall|feedback/i;

    const detected = [];
    fbHeaders.forEach(h => {
      if (excludePattern.test(h.trim())) return;

      const vals = fbRows.map(r => String(r[h] ?? '').trim()).filter(Boolean);
      if (!vals.length) return;

      let numericCount = 0;
      let validScaleCount = 0;
      vals.forEach(v => {
        const parsed = parseNumericRating(v);
        if (parsed && !isNaN(parsed.num)) {
          numericCount++;
          if (parsed.num >= 0 && parsed.num <= 10) validScaleCount++;
        }
      });

      const numericRatio = numericCount / vals.length;
      const inRatingRangeRatio = validScaleCount / vals.length;
      if ((includePattern.test(h) && numericRatio >= 0.5) || (numericRatio >= 0.8 && inRatingRangeRatio >= 0.8)) {
        detected.push(h);
      }
    });

    if (detected.length) return detected;

    // Fallback: single best header match
    const single = findBestHeader(fbHeaders, [
      /overall.*rat/i, /trainer.*rat/i, /session.*rat/i, /rat(ing|e)/i,
      /feedback.*score/i, /\bscore\b/i, /\bstars?\b/i, /out\s*of\s*5/i,
      /experience/i, /satisf/i, /feedback/i
    ]);
    return single ? [single] : (fbHeaders.length ? [fbHeaders[fbHeaders.length - 1]] : []);
  }

  function getSelectedRatingCols() {
    const checked = Array.from(document.querySelectorAll('#fmFbRatingColsWrap input[type="checkbox"]:checked'))
      .map(inp => inp.value);
    return checked;
  }

  function renderRatingColumnCheckboxes(headers, selectedSet) {
    const wrap = document.getElementById('fmFbRatingColsWrap');
    if (!wrap) return;
    wrap.innerHTML = '';
    headers.forEach(h => {
      const label = document.createElement('label');
      const isChecked = selectedSet.has(h);
      label.className = 'fm-col-chip' + (isChecked ? ' checked' : '');

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.value = h;
      cb.checked = isChecked;
      cb.addEventListener('change', () => {
        label.classList.toggle('checked', cb.checked);
        runMerge();
      });

      const span = document.createElement('span');
      span.textContent = h;
      label.appendChild(cb);
      label.appendChild(span);
      wrap.appendChild(label);
    });
  }

  function parseNumericRating(raw) {
    const s = String(raw ?? '').trim();
    if (!s) return null;
    // Reject date strings like "9/11/2026" or "12/21/2026 12:30:00"
    if (/^\d{1,4}[\/\-]\d{1,2}[\/\-]\d{1,4}/.test(s)) return null;
    // Matches "4/5", "4.5 / 5", "4 out of 5", "5 - Excellent", "4 stars", "4"
    const fracMatch = s.match(/^(\d+(?:\.\d+)?)\s*(?:\/|out\s+of)\s*(\d+(?:\.\d+)?)/i);
    if (fracMatch) {
      return { num: parseFloat(fracMatch[1]), base: parseFloat(fracMatch[2]), alreadyRatio: true };
    }
    const leadMatch = s.match(/(\d+(?:\.\d+)?)/);
    if (leadMatch) {
      return { num: parseFloat(leadMatch[1]), base: null, alreadyRatio: false };
    }
    return null;
  }

  function formatAvgNumber(num) {
    return Number.isInteger(num) ? String(num) : String(Number(num.toFixed(1)));
  }

  function formatRatingValue(num, scale, detectedBase) {
    if (num === null || num === undefined || isNaN(num)) return '';
    const cleanNum = formatAvgNumber(num);
    if (scale === 'raw') return cleanNum;
    const targetScale = scale === '10' ? 10 : 5;
    if (detectedBase && scale === String(detectedBase)) return `${cleanNum}/${detectedBase}`;
    return `${cleanNum}/${targetScale}`;
  }

  /* ---------- UI Population Helpers ---------- */

  function populateSelect(id, options, selectedVal) {
    const sel = document.getElementById(id);
    if (!sel) return;
    sel.innerHTML = '';
    options.forEach(opt => {
      const el = document.createElement('option');
      el.value = opt;
      el.textContent = opt;
      if (opt === selectedVal) el.selected = true;
      sel.appendChild(el);
    });
  }

  function updateStatusBadges() {
    const attStatus = document.getElementById('fmAttStatus');
    const fbStatus = document.getElementById('fmFbStatus');
    if (attStatus) {
      if (state.attendance.rows.length) {
        attStatus.textContent = `✓ ${state.attendance.rows.length} students loaded${state.attendance.fileName ? ' (' + state.attendance.fileName + ')' : ''}`;
        attStatus.className = 'fm-status loaded';
      } else {
        attStatus.textContent = 'No attendance data loaded yet';
        attStatus.className = 'fm-status';
      }
    }
    if (fbStatus) {
      if (state.feedback.rows.length) {
        fbStatus.textContent = `✓ ${state.feedback.rows.length} responses loaded${state.feedback.fileName ? ' (' + state.feedback.fileName + ')' : ''}`;
        fbStatus.className = 'fm-status loaded';
      } else {
        fbStatus.textContent = 'No feedback data loaded yet';
        fbStatus.className = 'fm-status';
      }
    }
  }

  function refreshColumnDropdowns() {
    const best = detectMatchColumns();
    const ratingCols = detectRatingColumns(state.feedback.headers, state.feedback.rows);

    populateSelect('fmAttMatchCol', state.attendance.headers, best.attCol);
    populateSelect('fmFbMatchCol', state.feedback.headers, best.fbCol);
    renderRatingColumnCheckboxes(state.feedback.headers, new Set(ratingCols));

    const ready = state.attendance.rows.length > 0 && state.feedback.rows.length > 0;
    const settingsCard = document.getElementById('fmSettingsCard');
    const resultCard = document.getElementById('fmResultCard');
    if (settingsCard) settingsCard.hidden = !ready;
    if (resultCard) resultCard.hidden = !ready;

    if (ready) runMerge();
  }

  /* ---------- Core Matching Engine ---------- */

  function runMerge() {
    const attCol = document.getElementById('fmAttMatchCol')?.value || state.attendance.headers[0] || '';
    const fbCol = document.getElementById('fmFbMatchCol')?.value || state.feedback.headers[0] || '';
    const ratingCols = getSelectedRatingCols();
    const scale = document.getElementById('fmRatingScale')?.value || 'raw';
    const missingText = document.getElementById('fmMissingText')?.value ?? 'Not Submitted';

    // Secondary fallback columns for higher match accuracy
    const attEmailCol = findBestHeader(state.attendance.headers, [/e-?mail/i]);
    const fbEmailCol = findBestHeader(state.feedback.headers, [/e-?mail/i]);
    const attPhoneCol = findBestHeader(state.attendance.headers, [/phone/i, /mobile/i, /contact/i]);
    const fbPhoneCol = findBestHeader(state.feedback.headers, [/phone/i, /mobile/i, /contact/i]);
    const attNameCol = findBestHeader(state.attendance.headers, [/student\s*name/i, /full\s*name/i, /\bname\b/i]);
    const fbNameCol = findBestHeader(state.feedback.headers, [/student\s*name/i, /full\s*name/i, /\bname\b/i]);

    // Helper: extract/normalize TASK IDs despite real-world student typos
    // e.g. "T26encs01673 aiml" -> "t26encs01673", "t26encs0l660" -> "t26encs01660", "t26encno1644" -> tail "t26:01644"
    function extractTaskToken(val) {
      const cleaned = String(val ?? '').trim().toLowerCase().split(/\s+/)[0] || '';
      return cleaned.replace(/[^a-z0-9]/g, '');
    }
    function fixTaskTailKey(token) {
      if (!token) return '';
      // Fix lookalike letters in the last 5 chars (l/i -> 1, o -> 0)
      if (token.length >= 9 && token.startsWith('t')) {
        const prefix = token.slice(0, -5);
        const tail = token.slice(-5).replace(/[li]/g, '1').replace(/o/g, '0');
        if (/^\d{5}$/.test(tail)) {
          const yearMatch = prefix.match(/^(?:ts|t)?(\d{2})/);
          if (yearMatch) return `t${yearMatch[1]}:${tail}`;
        }
      }
      return '';
    }
    function normTaskFixed(token) {
      if (token.length >= 9 && token.startsWith('t')) {
        const prefix = token.slice(0, -5);
        const tail = token.slice(-5).replace(/[li]/g, '1').replace(/o/g, '0');
        return prefix + tail;
      }
      return token;
    }

    // Build lookup maps (if a student submitted twice, later row overwrites earlier row = keeps latest!)
    const byPrimary = new Map();
    const byIdFixed = new Map();
    const byIdYearTail = new Map(); // tracks array to avoid ambiguous matches across colleges
    const byEmail = new Map();
    const byPhone = new Map();
    const byName = new Map();

    state.feedback.rows.forEach(fbRow => {
      const rawToken = extractTaskToken(fbRow[fbCol]);
      const pk = normKey(rawToken || fbRow[fbCol]);
      if (pk) byPrimary.set(pk, fbRow);
      const fixed = normTaskFixed(rawToken);
      if (fixed) byIdFixed.set(fixed, fbRow);
      const yt = fixTaskTailKey(rawToken);
      if (yt) {
        if (!byIdYearTail.has(yt)) byIdYearTail.set(yt, []);
        byIdYearTail.get(yt).push(fbRow);
      }
      if (fbEmailCol) {
        const ek = normEmail(fbRow[fbEmailCol]);
        if (ek) byEmail.set(ek, fbRow);
      }
      if (fbPhoneCol) {
        const ph = normPhone(fbRow[fbPhoneCol]);
        if (ph) byPhone.set(ph, fbRow);
      }
      if (fbNameCol) {
        const nk = normKey(fbRow[fbNameCol]);
        if (nk) byName.set(nk, fbRow);
      }
    });

    // Iterate attendance rows in EXACT original order
    state.merged = state.attendance.rows.map(attRow => {
      let matched = null;
      let matchVia = '';

      const rawAttToken = extractTaskToken(attRow[attCol]);
      const pk = normKey(rawAttToken || attRow[attCol]);
      const attFixed = normTaskFixed(rawAttToken);
      const attYt = fixTaskTailKey(rawAttToken);

      if (pk && byPrimary.has(pk)) {
        matched = byPrimary.get(pk);
        matchVia = 'Exact';
      } else if (attFixed && byIdFixed.has(attFixed)) {
        matched = byIdFixed.get(attFixed);
        matchVia = 'ID Fix';
      } else if (attEmailCol && fbEmailCol) {
        const ek = normEmail(attRow[attEmailCol]);
        if (ek && byEmail.has(ek)) {
          matched = byEmail.get(ek);
          matchVia = 'Email';
        }
      }
      if (!matched && attPhoneCol && fbPhoneCol) {
        const ph = normPhone(attRow[attPhoneCol]);
        if (ph && byPhone.has(ph)) {
          matched = byPhone.get(ph);
          matchVia = 'Phone';
        }
      }
      if (!matched && attYt && byIdYearTail.has(attYt) && byIdYearTail.get(attYt).length === 1) {
        matched = byIdYearTail.get(attYt)[0];
        matchVia = 'ID Fix';
      }
      if (!matched && attNameCol && fbNameCol) {
        const nk = normKey(attRow[attNameCol]);
        if (nk && byName.has(nk)) {
          matched = byName.get(nk);
          matchVia = 'Name';
        }
      }

      if (matched && ratingCols.length) {
        const values = [];
        const parts = [];
        let firstBase = null;
        let firstRawText = '';

        ratingCols.forEach(col => {
          const raw = String(matched[col] ?? '').trim();
          if (!raw) return;
          if (!firstRawText) firstRawText = raw;
          const parsed = parseNumericRating(raw);
          if (parsed && !isNaN(parsed.num)) {
            values.push(parsed.num);
            if (!firstBase && parsed.base) firstBase = parsed.base;
            parts.push(`${col}: ${raw}`);
          }
        });

        if (values.length) {
          const avgNum = values.reduce((a, b) => a + b, 0) / values.length;
          const formattedText = formatRatingValue(avgNum, scale, firstBase);
          const breakdown = values.length > 1
            ? `Average of ${values.length} columns (${parts.join(', ')})`
            : parts[0];
          return {
            attRow,
            rawFeedback: firstRawText,
            ratingFormatted: formattedText,
            ratingNum: Number(avgNum.toFixed(2)),
            breakdown,
            status: 'matched',
            matchVia
          };
        }

        // Single non-numeric feedback value fallback
        if (ratingCols.length === 1 && firstRawText) {
          return {
            attRow,
            rawFeedback: firstRawText,
            ratingFormatted: firstRawText,
            ratingNum: null,
            breakdown: `${ratingCols[0]}: ${firstRawText}`,
            status: 'matched',
            matchVia
          };
        }
      }

      return {
        attRow,
        rawFeedback: '',
        ratingFormatted: missingText,
        ratingNum: null,
        breakdown: 'No feedback found for this student',
        status: 'missing',
        matchVia: ''
      };
    });

    renderStatsAndTable();
  }

  function isOldFeedbackColumn(header) {
    return /\bfeedback\b/i.test(String(header ?? '').trim());
  }

  function isHiddenAttendanceColumn(header) {
    const h = String(header ?? '').trim();
    if (!h) return false;
    // Never hide summary/total/count/identity columns like "Total Days", "Present Days", "Attendance"
    if (/total|present|absent|count|percent|%|avg|average|rating|score|roll|name|email|phone|mobile|id\b|s\.?\s*no|sr\.?\s*no/i.test(h)) {
      return false;
    }
    const monthNames = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*';
    // e.g. "08-Dec-26", "08-Dec-2026", "8 Dec 26", "Dec 8", "Dec-08-26"
    if (new RegExp(`^\\d{1,2}[\\s\\-/.]+${monthNames}(?:[\\s\\-/.]+\\d{2,4})?$`, 'i').test(h)) return true;
    if (new RegExp(`^${monthNames}[\\s\\-/.]+\\d{1,2}(?:[\\s\\-/.]+\\d{2,4})?$`, 'i').test(h)) return true;
    // e.g. "08/12/2026", "08-12-26", "2026-12-08", "08/12"
    if (/^\d{1,4}[\-/.]\d{1,2}(?:[\-/.]\d{1,4})?$/.test(h)) return true;
    // e.g. "Day 1", "Day-2", "D1", "Session 3", "Mon", "Tuesday"
    if (/^(?:day|session|class|lec|lecture)[\s\-_]*\d+$/i.test(h)) return true;
    if (/^d\d{1,2}$/i.test(h)) return true;
    if (/^(?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)(?:day)?$/i.test(h)) return true;
    // Excel serial date numbers (e.g. 46364 for Dec 2026)
    if (/^\d{5}$/.test(h)) {
      const n = Number(h);
      if (n >= 40000 && n <= 60000) return true;
    }
    return false;
  }

  function getVisibleAttendanceHeaders() {
    const hideDates = Boolean(document.getElementById('fmHideDateCols')?.checked);
    const all = state.attendance.headers;
    const kept = all.filter(h => {
      if (isOldFeedbackColumn(h)) return false;
      if (hideDates && isHiddenAttendanceColumn(h)) return false;
      return true;
    });
    return kept.length ? kept : all;
  }

  function updateHideDatesLabel() {
    const label = document.getElementById('fmHideDateColsLabel');
    if (!label) return;
    const dateCount = state.attendance.headers.filter(isHiddenAttendanceColumn).length;
    label.textContent = dateCount > 0
      ? `Hide date / day columns (${dateCount} detected)`
      : 'Hide date / day columns';
  }

  function renderStatsAndTable() {
    const newColName = (document.getElementById('fmNewColName')?.value || 'Feedback').trim() || 'Feedback';
    const total = state.merged.length;
    const matched = state.merged.filter(r => r.status === 'matched').length;
    const missing = total - matched;
    const numeric = state.merged.map(r => r.ratingNum).filter(n => typeof n === 'number' && !isNaN(n));
    const avg = numeric.length ? (numeric.reduce((a, b) => a + b, 0) / numeric.length).toFixed(2) : '—';
    const scale = document.getElementById('fmRatingScale')?.value || 'raw';
    const avgDisplay = numeric.length ? (scale === 'raw' ? avg : `${avg}/${scale}`) : '—';

    const setStat = (id, v) => {
      const el = document.getElementById(id);
      if (el) el.textContent = v;
    };
    setStat('fmStatTotal', String(total));
    setStat('fmStatMatched', String(matched));
    setStat('fmStatMissing', String(missing));
    setStat('fmStatAvg', avgDisplay);

    const thead = document.getElementById('fmResultHead');
    const tbody = document.getElementById('fmResultBody');
    if (!thead || !tbody) return;

    updateHideDatesLabel();
    const headers = getVisibleAttendanceHeaders();
    thead.innerHTML = '';
    const hr = document.createElement('tr');
    const snoTh = document.createElement('th');
    snoTh.textContent = '#';
    hr.appendChild(snoTh);
    headers.forEach(h => {
      const th = document.createElement('th');
      th.textContent = h;
      hr.appendChild(th);
    });
    const ratingTh = document.createElement('th');
    ratingTh.className = 'fm-rating-col-head';
    ratingTh.textContent = newColName;
    hr.appendChild(ratingTh);
    const statusTh = document.createElement('th');
    statusTh.textContent = 'Status';
    hr.appendChild(statusTh);
    thead.appendChild(hr);

    tbody.innerHTML = '';
    state.merged.forEach((item, idx) => {
      if (state.filter === 'matched' && item.status !== 'matched') return;
      if (state.filter === 'missing' && item.status !== 'missing') return;

      const tr = document.createElement('tr');
      if (item.status === 'missing') tr.className = 'fm-row-missing';

      const idxTd = document.createElement('td');
      idxTd.className = 'fm-sno-cell';
      idxTd.textContent = String(idx + 1);
      tr.appendChild(idxTd);

      headers.forEach(h => {
        const td = document.createElement('td');
        td.textContent = item.attRow[h] ?? '';
        tr.appendChild(td);
      });

      const rateTd = document.createElement('td');
      rateTd.className = 'fm-rating-cell';
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.className = 'fm-rating-input';
      inp.value = item.ratingFormatted;
      inp.title = item.breakdown || '';
      inp.setAttribute('aria-label', `${newColName} for row ${idx + 1}`);
      inp.addEventListener('change', () => {
        const val = inp.value.trim();
        item.ratingFormatted = val;
        const parsed = parseNumericRating(val);
        item.ratingNum = parsed ? parsed.num : null;
        item.status = val && !/^(not\s*submitted|n\/?a|-)$/i.test(val) ? 'matched' : 'missing';
        item.matchVia = item.status === 'matched' ? (item.matchVia || 'Manual') : '';
        renderStatsAndTable();
      });
      rateTd.appendChild(inp);
      tr.appendChild(rateTd);

      const stTd = document.createElement('td');
      const badge = document.createElement('span');
      if (item.status === 'matched') {
        badge.className = 'fm-badge fm-badge-ok';
        badge.textContent = `✓ ${item.matchVia || 'Matched'}`;
      } else {
        badge.className = 'fm-badge fm-badge-miss';
        badge.textContent = 'Missing';
      }
      stTd.appendChild(badge);
      tr.appendChild(stTd);

      tbody.appendChild(tr);
    });

    if (!tbody.children.length) {
      const emptyTr = document.createElement('tr');
      const emptyTd = document.createElement('td');
      emptyTd.colSpan = headers.length + 3;
      emptyTd.style.padding = '20px';
      emptyTd.style.color = '#64748b';
      emptyTd.textContent = 'No rows match this filter.';
      emptyTr.appendChild(emptyTd);
      tbody.appendChild(emptyTr);
    }

    const tfoot = document.getElementById('fmResultFoot');
    if (tfoot) {
      tfoot.innerHTML = '';
      if (state.merged.length) {
        const fr = document.createElement('tr');
        const labelTd = document.createElement('td');
        labelTd.colSpan = headers.length + 1;
        labelTd.style.textAlign = 'right';
        labelTd.textContent = `Class Average (${matched} of ${total} submitted):`;
        const valTd = document.createElement('td');
        valTd.className = 'fm-avg-foot-cell';
        valTd.textContent = avgDisplay;
        const stTd = document.createElement('td');
        stTd.textContent = '';
        fr.appendChild(labelTd);
        fr.appendChild(valTd);
        fr.appendChild(stTd);
        tfoot.appendChild(fr);
      }
    }
  }

  /* ---------- Toast Feedback ---------- */

  function showToast(msg, isError = false) {
    const el = document.getElementById('fmToast');
    if (!el) return;
    el.textContent = msg;
    el.className = 'fm-toast show' + (isError ? ' err' : '');
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => {
      el.className = 'fm-toast';
    }, 3200);
  }

  /* ---------- Export & Copy Actions ---------- */

  function copyRatingColumn() {
    if (!state.merged.length) return;
    const text = state.merged.map(r => r.ratingFormatted).join('\n');
    copyText(text, `Copied ${state.merged.length} ratings in exact Attendance order! Paste with Ctrl+V.`);
  }

  function copyFullTable() {
    if (!state.merged.length) return;
    const newColName = (document.getElementById('fmNewColName')?.value || 'Feedback').trim() || 'Feedback';
    const attHeaders = getVisibleAttendanceHeaders();
    const headers = [...attHeaders, newColName];
    const lines = [headers.join('\t')];
    state.merged.forEach(item => {
      const vals = attHeaders.map(h => String(item.attRow[h] ?? '').replace(/[\t\r\n]+/g, ' '));
      vals.push(String(item.ratingFormatted ?? '').replace(/[\t\r\n]+/g, ' '));
      lines.push(vals.join('\t'));
    });
    copyText(lines.join('\n'), `Copied full merged table (${state.merged.length} rows)! Paste into Excel, Google Sheets, or Word.`);
  }

  function copyText(text, okMsg) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => showToast(okMsg)).catch(() => fallbackCopy(text, okMsg));
    } else {
      fallbackCopy(text, okMsg);
    }
  }

  function fallbackCopy(text, okMsg) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      showToast(okMsg);
    } catch (e) {
      showToast('Copy failed — please use Download CSV/Excel instead.', true);
    }
    ta.remove();
  }

  function csvEscape(val) {
    const s = String(val ?? '');
    if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function downloadCsv() {
    if (!state.merged.length) return;
    const newColName = (document.getElementById('fmNewColName')?.value || 'Feedback').trim() || 'Feedback';
    const attHeaders = getVisibleAttendanceHeaders();
    const headers = [...attHeaders, newColName];
    const lines = [];
    if (state.attendance.metaLines && state.attendance.metaLines.length) {
      state.attendance.metaLines.forEach(metaRow => {
        if (!metaRow.some(c => String(c ?? '').trim() !== '')) {
          lines.push('');
        } else {
          lines.push(metaRow.map(csvEscape).join(','));
        }
      });
    }
    lines.push(headers.map(csvEscape).join(','));
    state.merged.forEach(item => {
      const vals = attHeaders.map(h => csvEscape(item.attRow[h] ?? ''));
      vals.push(csvEscape(item.ratingFormatted ?? ''));
      lines.push(vals.join(','));
    });
    const numeric = state.merged.map(r => r.ratingNum).filter(n => typeof n === 'number' && !isNaN(n));
    if (numeric.length) {
      const scale = document.getElementById('fmRatingScale')?.value || 'raw';
      const avg = (numeric.reduce((a, b) => a + b, 0) / numeric.length).toFixed(2);
      const avgDisplay = scale === 'raw' ? avg : `${avg}/${scale}`;
      const footer = attHeaders.map((_, i) => (i === attHeaders.length - 1 ? 'Average' : ''));
      footer.push(avgDisplay);
      lines.push(footer.map(csvEscape).join(','));
    }
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    triggerDownload(blob, 'Attendance_With_Feedback_Ratings.csv');
    showToast('Downloaded Attendance_With_Feedback_Ratings.csv');
  }

  function downloadExcel() {
    if (!state.merged.length) return;
    if (typeof XLSX === 'undefined') {
      showToast('Excel library unavailable offline — downloading CSV instead.', false);
      downloadCsv();
      return;
    }
    const newColName = (document.getElementById('fmNewColName')?.value || 'Feedback').trim() || 'Feedback';
    const attHeaders = getVisibleAttendanceHeaders();
    const headers = [...attHeaders, newColName];
    const aoa = [];
    if (state.attendance.metaLines && state.attendance.metaLines.length) {
      state.attendance.metaLines.forEach(metaRow => {
        aoa.push(metaRow.map(c => (c !== undefined && c !== null ? String(c) : '')));
      });
    }
    aoa.push(headers);
    state.merged.forEach(item => {
      const vals = attHeaders.map(h => item.attRow[h] ?? '');
      vals.push(item.ratingFormatted ?? '');
      aoa.push(vals);
    });
    const numeric = state.merged.map(r => r.ratingNum).filter(n => typeof n === 'number' && !isNaN(n));
    if (numeric.length) {
      const scale = document.getElementById('fmRatingScale')?.value || 'raw';
      const avg = (numeric.reduce((a, b) => a + b, 0) / numeric.length).toFixed(2);
      const avgDisplay = scale === 'raw' ? avg : `${avg}/${scale}`;
      const footer = attHeaders.map((_, i) => (i === attHeaders.length - 1 ? 'Average' : ''));
      footer.push(avgDisplay);
      aoa.push(footer);
    }
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    // Auto-size columns reasonably
    ws['!cols'] = headers.map((h, i) => {
      let maxLen = String(h).length;
      aoa.slice(1).forEach(r => {
        const len = String(r[i] ?? '').length;
        if (len > maxLen) maxLen = len;
      });
      return { wch: Math.min(40, Math.max(12, maxLen + 3)) };
    });
    XLSX.utils.book_append_sheet(wb, ws, 'Attendance + Feedback');
    XLSX.writeFile(wb, 'Attendance_With_Feedback_Ratings.xlsx');
    showToast('Downloaded Attendance_With_Feedback_Ratings.xlsx');
  }

  function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /* ---------- Sample Data Loader ---------- */

  function loadSampleData() {
    const attSample = [
      'Roll No\tStudent Name\tEmail\t08-Dec-26\t09-Dec-26\t10-Dec-26\t11-Dec-26\t12-Dec-26\tTotal Days',
      '21A101\tAarav Sharma\taarav@college.edu\tP\tP\tP\tP\tP\t5',
      '21A102\tBhavya Reddy\tbhavya@college.edu\tP\tP\tA\tP\tP\t4',
      '21A103\tCharan Kumar\tcharan@college.edu\tP\tP\tP\tA\tP\t4',
      '21A104\tDivya Nair\tdivya@college.edu\tP\tP\tP\tP\tP\t5',
      '21A105\tEshwar Rao\teshwar@college.edu\tP\tA\tP\tP\tP\t4',
      '21A106\tFarah Khan\tfarah@college.edu\tP\tP\tP\tP\tP\t5'
    ].join('\n');

    // Intentionally shuffled order with 3 rating columns (like Google Forms responses!)
    const fbSample = [
      'Timestamp\tRoll No\tFull Name\tEmail\tTrainer Rating\tContent Rating\tOverall Rating',
      '30-12-2026 15:01\t21A104\tDivya Nair\tdivya@college.edu\t5\t5\t5',
      '30-12-2026 15:02\t21A102\tBhavya Reddy\tbhavya@college.edu\t4\t5\t4',
      '30-12-2026 15:03\t21A106\tFarah Khan\tfarah@college.edu\t5\t4\t5',
      '30-12-2026 15:04\t21A101\tAarav Sharma\taarav@college.edu\t4\t4\t4',
      '30-12-2026 15:05\t21A105\tEshwar Rao\teshwar@college.edu\t3\t4\t3'
    ].join('\n');

    const attTa = document.getElementById('fmAttPaste');
    const fbTa = document.getElementById('fmFbPaste');
    if (attTa) attTa.value = attSample;
    if (fbTa) fbTa.value = fbSample;

    state.attendance = { ...parseDelimitedText(attSample), fileName: 'Sample Attendance' };
    state.feedback = { ...parseDelimitedText(fbSample), fileName: 'Sample Feedback (shuffled)' };
    state.filter = 'all';
    updateFilterButtons();
    updateStatusBadges();
    refreshColumnDropdowns();
    showToast('Loaded sample data — notice Feedback was shuffled, matched automatically in Attendance order!');
  }

  function clearAll() {
    state.attendance = { headers: [], rows: [], metaLines: [], collegeName: '', fileName: '' };
    state.feedback = { headers: [], rows: [], metaLines: [], collegeName: '', fileName: '' };
    state.merged = [];
    state.filter = 'all';
    ['fmAttFile', 'fmFbFile', 'fmAttPaste', 'fmFbPaste'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.value = '';
    });
    const settingsCard = document.getElementById('fmSettingsCard');
    const resultCard = document.getElementById('fmResultCard');
    if (settingsCard) settingsCard.hidden = true;
    if (resultCard) resultCard.hidden = true;
    updateFilterButtons();
    updateStatusBadges();
    showToast('Cleared Attendance & Feedback data.');
  }

  function updateFilterButtons() {
    document.querySelectorAll('.fm-filter-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.filter === state.filter);
    });
  }

  /* ---------- Event Wiring ---------- */

  function initFeedbackMatcher() {
    const attFile = document.getElementById('fmAttFile');
    const fbFile = document.getElementById('fmFbFile');
    const attPaste = document.getElementById('fmAttPaste');
    const fbPaste = document.getElementById('fmFbPaste');

    if (attFile) {
      attFile.addEventListener('change', async () => {
        const f = attFile.files?.[0];
        if (!f) return;
        try {
          const parsed = await parseFile(f);
          if (!parsed.rows.length) {
            showToast('Attendance file looks empty or missing data rows.', true);
            return;
          }
          state.attendance = { ...parsed, fileName: f.name };
          if (attPaste) attPaste.value = '';
          updateStatusBadges();
          refreshColumnDropdowns();
        } catch (err) {
          showToast(err.message, true);
        }
      });
    }

    if (fbFile) {
      fbFile.addEventListener('change', async () => {
        const f = fbFile.files?.[0];
        if (!f) return;
        try {
          const parsed = await parseFile(f);
          if (!parsed.rows.length) {
            showToast('Feedback file looks empty or missing data rows.', true);
            return;
          }
          state.feedback = { ...parsed, fileName: f.name };
          if (fbPaste) fbPaste.value = '';
          updateStatusBadges();
          refreshColumnDropdowns();
        } catch (err) {
          showToast(err.message, true);
        }
      });
    }

    const handlePaste = (ta, target) => {
      const parsed = parseDelimitedText(ta.value);
      if (parsed.headers.length && parsed.rows.length) {
        state[target] = { ...parsed, fileName: 'Pasted data' };
      } else {
        state[target] = { headers: [], rows: [], metaLines: [], collegeName: '', fileName: '' };
      }
      updateStatusBadges();
      refreshColumnDropdowns();
    };

    if (attPaste) attPaste.addEventListener('input', () => handlePaste(attPaste, 'attendance'));
    if (fbPaste) fbPaste.addEventListener('input', () => handlePaste(fbPaste, 'feedback'));

    ['fmAttMatchCol', 'fmFbMatchCol', 'fmRatingScale', 'fmMissingText'].forEach(id => {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener('change', runMerge);
        el.addEventListener('input', runMerge);
      }
    });

    document.getElementById('fmSelectAllRatingCols')?.addEventListener('click', () => {
      document.querySelectorAll('#fmFbRatingColsWrap input[type="checkbox"]').forEach(cb => {
        cb.checked = true;
        cb.closest('.fm-col-chip')?.classList.add('checked');
      });
      runMerge();
    });

    document.getElementById('fmClearRatingCols')?.addEventListener('click', () => {
      document.querySelectorAll('#fmFbRatingColsWrap input[type="checkbox"]').forEach(cb => {
        cb.checked = false;
        cb.closest('.fm-col-chip')?.classList.remove('checked');
      });
      runMerge();
    });

    const newColInp = document.getElementById('fmNewColName');
    if (newColInp) newColInp.addEventListener('input', renderStatsAndTable);

    const hideDateToggle = document.getElementById('fmHideDateCols');
    if (hideDateToggle) hideDateToggle.addEventListener('change', renderStatsAndTable);

    document.querySelectorAll('.fm-filter-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.filter = btn.dataset.filter || 'all';
        updateFilterButtons();
        renderStatsAndTable();
      });
    });

    document.getElementById('fmLoadSampleBtn')?.addEventListener('click', loadSampleData);
    document.getElementById('fmClearBtn')?.addEventListener('click', clearAll);
    document.getElementById('fmCopyRatingsBtn')?.addEventListener('click', copyRatingColumn);
    document.getElementById('fmCopyTableBtn')?.addEventListener('click', copyFullTable);
    document.getElementById('fmDownloadXlsxBtn')?.addEventListener('click', downloadExcel);
    document.getElementById('fmDownloadCsvBtn')?.addEventListener('click', downloadCsv);

    updateStatusBadges();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initFeedbackMatcher);
  } else {
    initFeedbackMatcher();
  }
})();
