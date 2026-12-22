/* THREADLINE — Static Fashion Discovery & CX Intelligence Workbench */
(function () {
  'use strict';

  const C = {
    rose: '#e05a47',
    gold: '#f5b841',
    teal: '#14b8a6',
    sapphire: '#38bdf8',
    violet: '#a78bfa',
    slate: '#64748b',
  };

  const state = {
    data: null,
    filters: { device: 'ALL', channel: 'ALL', variant: 'ALL' },
    activeTab: 'overview',
    simSearchVariant: 'treatment',
    activeExpKey: null,
    roadmapStatus: 'ALL',
    activeSqlKey: null,
    activeTableauView: null,
    charts: {},
    sorts: {},
  };

  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

  const fmtInt = (n) => Math.round(Number(n || 0)).toLocaleString('en-IN');
  const fmtPct = (n, d = 1) => `${Number(n || 0).toFixed(d)}%`;
  const fmtInr = (n, compact = true) => {
    const v = Number(n || 0);
    if (compact) {
      if (Math.abs(v) >= 1e5) return `₹${(v / 1e5).toFixed(2)}L`;
      if (Math.abs(v) >= 1e3) return `₹${(v / 1e3).toFixed(1)}K`;
    }
    return `₹${Math.round(v).toLocaleString('en-IN')}`;
  };

  function destroyChart(id) {
    if (state.charts[id]) {
      state.charts[id].destroy();
      delete state.charts[id];
    }
  }

  function makeChart(id, config) {
    destroyChart(id);
    const canvas = document.getElementById(id);
    if (!canvas || !window.Chart) return null;
    config.options = config.options || {};
    config.options.responsive = true;
    config.options.maintainAspectRatio = false;
    state.charts[id] = new Chart(canvas.getContext('2d'), config);
    return state.charts[id];
  }

  function initChartDefaults() {
    if (!window.Chart) return;
    Chart.defaults.color = '#9ca3af';
    Chart.defaults.borderColor = 'rgba(148, 163, 184, 0.12)';
    Chart.defaults.font.family = "'Inter', -apple-system, sans-serif";
    Chart.defaults.font.size = 11.5;
    Chart.defaults.plugins.legend.labels.boxWidth = 12;
    Chart.defaults.plugins.legend.labels.usePointStyle = true;
    Chart.defaults.plugins.tooltip.backgroundColor = '#0c101a';
    Chart.defaults.plugins.tooltip.borderColor = 'rgba(148, 163, 184, 0.35)';
    Chart.defaults.plugins.tooltip.borderWidth = 1;
  }

  async function loadAllData() {
    const names = ['metadata', 'overview', 'funnel_search', 'experiments', 'feedback_catalog', 'roadmap_sql'];
    const pairs = await Promise.all(
      names.map(async (name) => {
        const res = await fetch(`./data/${name}.json`);
        if (!res.ok) throw new Error(`HTTP ${res.status} loading ./data/${name}.json`);
        return [name, await res.json()];
      })
    );
    return Object.fromEntries(pairs);
  }

  function getFilteredFunnel() {
    const cube = state.data.funnel_search.session_funnel_cube;
    const stepsMeta = state.data.funnel_search.funnel_steps_meta;
    const rows = cube.filter((r) => {
      if (state.filters.device !== 'ALL' && r.device !== state.filters.device) return false;
      if (state.filters.channel !== 'ALL' && r.channel !== state.filters.channel) return false;
      if (state.filters.variant !== 'ALL' && r.variant !== state.filters.variant) return false;
      return true;
    });
    const agg = { sessions: 0, orders: 0, revenue: 0, steps: {} };
    stepsMeta.forEach((s) => { agg.steps[s.event_name] = 0; });
    rows.forEach((r) => {
      agg.sessions += r.sessions;
      agg.orders += r.orders;
      agg.revenue += r.revenue;
      stepsMeta.forEach((s) => { agg.steps[s.event_name] += r.steps[s.event_name] || 0; });
    });
    return agg;
  }

  function initHeaderAndFilters() {
    const m = state.data.metadata;
    document.getElementById('badge-catalog').textContent = `${m.total_skus} SKUs • ${m.total_categories} Categories`;
    document.getElementById('badge-volume').textContent = `${m.total_sessions} Sessions • ${m.total_reviews} Reviews`;
    document.getElementById('badge-built').textContent = `Snapshot Built: ${m.built_at_utc}`;

    const fillSelect = (id, values) => {
      const sel = document.getElementById(id);
      values.forEach((v) => {
        const opt = document.createElement('option');
        opt.value = v;
        opt.textContent = v;
        sel.appendChild(opt);
      });
    };
    fillSelect('filter-device', m.filter_options.devices);
    fillSelect('filter-channel', m.filter_options.channels);
    fillSelect('filter-variant', m.filter_options.variants);

    // Search quick chips from synonym dictionary
    const chips = state.data.funnel_search.search.synonym_dictionary.slice(0, 4);
    document.getElementById('search-quick-chips').innerHTML = chips
      .map((s) => `<button type="button" class="chip" data-q="${esc(s.user_query)}">${esc(s.user_query)}</button>`)
      .join('');
    document.querySelectorAll('#search-quick-chips .chip').forEach((ch) => {
      ch.addEventListener('click', () => {
        document.getElementById('sim-search-input').value = ch.dataset.q;
        renderSearchSimulator();
      });
    });

    // Feedback complaint filter options
    const compSel = document.getElementById('fb-filter-complaint');
    state.data.feedback_catalog.feedback.complaint_categories.forEach((c) => {
      const opt = document.createElement('option');
      opt.value = c.category;
      opt.textContent = `${c.category} (${c.count})`;
      compSel.appendChild(opt);
    });

    // SQL query select
    const sqlSel = document.getElementById('sql-query-select');
    const sqls = state.data.roadmap_sql.sql_queries;
    sqlSel.innerHTML = sqls.map((q) => `<option value="${esc(q.key)}">${esc(q.title)}</option>`).join('');
    state.activeSqlKey = sqls[0].key;

    // Tableau view toggle
    const tv = state.data.roadmap_sql.tableau_views;
    state.activeTableauView = tv[0].name;
    document.getElementById('tableau-view-toggle').innerHTML = tv
      .map((v, i) => `<button type="button" class="toggle-btn ${i === 0 ? 'active' : ''}" data-view="${esc(v.name)}">${esc(v.name.replace('vw_tableau_', ''))}</button>`)
      .join('');
    document.querySelectorAll('#tableau-view-toggle .toggle-btn').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll('#tableau-view-toggle .toggle-btn').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        state.activeTableauView = b.dataset.view;
        renderTableauView();
      });
    });

    // Active experiment default
    const exps = state.data.experiments.experiments;
    const winExp = exps.find((e) => e.key === 'exp_semantic_size_fit_filters') || exps[0];
    state.activeExpKey = winExp.key;
  }

  function renderKPIs() {
    const ov = state.data.overview.kpis;
    const fn = getFilteredFunnel();
    const sr = state.data.funnel_search.search.summary;
    const fb = state.data.feedback_catalog.feedback.summary;

    const cvr = fn.sessions > 0 ? (fn.orders / fn.sessions) * 100 : 0;
    const atc = fn.sessions > 0 ? ((fn.steps.add_to_cart || 0) / fn.sessions) * 100 : 0;
    const aov = fn.orders > 0 ? fn.revenue / fn.orders : 0;
    const smallFit = fb.fit_consensus.find((f) => f.fit_verdict === 'Runs Small');

    document.getElementById('filter-summary-pill').textContent =
      `${fmtInt(fn.sessions)} sessions • ${fmtInt(fn.orders)} orders • ${fmtPct(cvr, 1)} CVR`;

    const cards = [
      { label: 'Active Users (MAU)', value: fmtInt(ov.active_users_mau), sub: `WAU: ${ov.estimated_wau} • Avg DAU: ${ov.avg_dau}`, cls: '', tip: 'Baseline unique shoppers across the seeded 21-day window.' },
      { label: 'Filtered Sessions', value: fmtInt(fn.sessions), sub: `${fmtPct((fn.sessions / ov.total_sessions) * 100, 1)} of ${ov.total_sessions} total`, cls: '', tip: 'Sessions matching active Device, Channel & A/B Variant filters.' },
      { label: 'Session Conversion Rate', value: fmtPct(cvr, 1), sub: `${fmtInt(fn.orders)} completed orders`, cls: 'pos', tip: 'Orders placed divided by filtered sessions.' },
      { label: 'Add-to-Bag Rate', value: fmtPct(atc, 1), sub: `${fmtInt(fn.steps.add_to_cart || 0)} sessions added to bag`, cls: '', tip: 'Share of filtered sessions firing add_to_cart event.' },
      { label: 'Gross Revenue (INR)', value: fmtInr(fn.revenue), sub: `Baseline total: ${fmtInr(ov.gross_revenue_inr)}`, cls: 'gold', tip: 'Total confirmed order value in INR for the filtered slice.' },
      { label: 'Average Order Value', value: fmtInr(aov, false), sub: `Repeat rate: ${fmtPct(ov.repeat_purchase_rate_pct, 1)}`, cls: '', tip: 'Gross revenue divided by filtered order count.' },
      { label: 'Search Zero-Result Rate', value: fmtPct(sr.zero_result_rate_pct, 1), sub: `${sr.zero_result_searches} of ${sr.total_searches} searches`, cls: 'rose', tip: 'Overall baseline share of searches returning 0 SKUs.' },
      { label: 'Avg Buyer Rating & Fit', value: `${fb.avg_rating.toFixed(2)} / 5`, sub: `Runs Small: ${fmtPct(smallFit ? smallFit.share_pct : 0, 1)} (${fb.total_reviews} revs)`, cls: 'rose', tip: 'Verified buyer rating and #1 fit issue across 96 reviews.' },
    ];

    document.getElementById('kpi-grid').innerHTML = cards
      .map(
        (c) => `
      <div class="kpi-card">
        <div class="kpi-head">
          <span class="kpi-label">${esc(c.label)}</span>
          <span class="kpi-tip" title="${esc(c.tip)}">?</span>
        </div>
        <div class="kpi-value">${esc(c.value)}</div>
        <div class="kpi-sub ${c.cls}">${esc(c.sub)}</div>
      </div>`
      )
      .join('');
  }

  // --- TAB A ---
  function renderOverview() {
    const ov = state.data.overview;

    makeChart('chart-ov-trend', {
      type: 'line',
      data: {
        labels: ov.daily_trend.map((d) => d.date.slice(5)),
        datasets: [
          { label: 'Sessions', data: ov.daily_trend.map((d) => d.sessions), borderColor: C.sapphire, backgroundColor: 'rgba(56,189,248,0.12)', fill: true, tension: 0.3 },
          { label: 'Searches', data: ov.daily_trend.map((d) => d.searches), borderColor: C.gold, tension: 0.3 },
          { label: 'Orders', data: ov.daily_trend.map((d) => d.orders), borderColor: C.teal, tension: 0.3 },
        ],
      },
    });

    makeChart('chart-ov-category', {
      type: 'bar',
      data: {
        labels: ov.category_performance.map((c) => c.category.split('&')[0].trim()),
        datasets: [
          { label: 'Revenue (₹)', data: ov.category_performance.map((c) => c.revenue), backgroundColor: 'rgba(224,90,71,0.7)', yAxisID: 'yRev' },
          { label: 'Return Rate (%)', type: 'line', data: ov.category_performance.map((c) => c.avg_return_rate_pct), borderColor: C.gold, backgroundColor: C.gold, yAxisID: 'yRet' },
        ],
      },
      options: {
        scales: {
          yRev: { position: 'left', ticks: { callback: (v) => fmtInr(v) } },
          yRet: { position: 'right', grid: { drawOnChartArea: false }, ticks: { callback: (v) => `${v}%` } },
        },
      },
    });

    makeChart('chart-ov-persona', {
      type: 'bar',
      data: {
        labels: ov.persona_segments.map((p) => p.persona),
        datasets: [
          { label: 'Session CVR (%)', data: ov.persona_segments.map((p) => p.session_cvr_pct), backgroundColor: [C.rose, C.gold, C.teal, C.sapphire] },
        ],
      },
      options: { scales: { y: { ticks: { callback: (v) => `${v}%` } } } },
    });

    // Cohort heatmap (monthly cohorts: cohort_month, cohort_size, retention: {M0..M4})
    const cohs = ov.cohorts || [];
    const monthKeys = [];
    cohs.forEach((c) => {
      Object.keys(c.retention || {}).forEach((mk) => {
        if (!monthKeys.includes(mk)) monthKeys.push(mk);
      });
    });
    monthKeys.sort((a, b) => Number(a.replace(/\D/g, '')) - Number(b.replace(/\D/g, '')));
    if (cohs.length && monthKeys.length) {
      let html = '<table class="heatmap-table"><thead><tr><th>Cohort</th><th>Size</th>';
      monthKeys.forEach((mk) => { html += `<th>${esc(mk)}</th>`; });
      html += '</tr></thead><tbody>';
      cohs.forEach((r) => {
        html += `<tr><td class="hm-row">${esc(r.cohort_month)}</td><td style="color:#9ca3af">${r.cohort_size}</td>`;
        monthKeys.forEach((mk) => {
          const val = (r.retention || {})[mk];
          if (val === undefined || val === null) {
            html += '<td></td>';
          } else {
            const v = Number(val);
            const alpha = 0.16 + Math.min(1, v / 100) * 0.72;
            html += `<td style="background:rgba(20,184,166,${alpha.toFixed(2)})">${v.toFixed(1)}%</td>`;
          }
        });
        html += '</tr>';
      });
      html += '</tbody></table>';
      document.getElementById('cohort-heatmap').innerHTML = html;
    } else {
      document.getElementById('cohort-heatmap').innerHTML = '<p class="card-sub">No cohort matrix rows present.</p>';
    }

    document.getElementById('feature-adoption-grid').innerHTML = ov.feature_adoption
      .map(
        (f) => `
      <div class="adopt-card">
        <div class="adopt-top"><strong>${esc(f.feature)}</strong><span style="font-family:var(--font-mono);color:var(--accent-gold)">${fmtPct(f.adoption_rate_pct, 1)}</span></div>
        <div class="adopt-bar"><div class="adopt-fill" style="width:${Math.min(100, f.adoption_rate_pct)}%"></div></div>
        <div class="card-sub" style="margin-top:5px;">${f.adopted_users} of ${ov.kpis.active_users_mau} active users</div>
      </div>`
      )
      .join('');
  }

  // --- TAB B ---
  function renderFunnelAndSearch() {
    const fn = getFilteredFunnel();
    const meta = state.data.funnel_search.funnel_steps_meta;
    const topSessions = Math.max(1, fn.steps[meta[0].event_name] || fn.sessions || 1);

    document.getElementById('funnel-sub').textContent =
      `Device: ${state.filters.device} • Channel: ${state.filters.channel} • Variant: ${state.filters.variant} (${fmtInt(fn.sessions)} sessions)`;

    const labels = meta.map((s) => s.label);
    const counts = meta.map((s) => fn.steps[s.event_name] || 0);

    makeChart('chart-fn-steps', {
      type: 'bar',
      data: {
        labels,
        datasets: [
          {
            label: 'Sessions',
            data: counts,
            backgroundColor: meta.map((s) => (s.is_micro ? 'rgba(167,139,250,0.65)' : 'rgba(224,90,71,0.78)')),
          },
        ],
      },
      options: { indexAxis: 'y' },
    });

    let prev = counts[0] || 0;
    document.querySelector('#table-funnel-steps tbody').innerHTML = meta
      .map((s, i) => {
        const cur = counts[i];
        const fromTop = (cur / topSessions) * 100;
        const stepConv = i === 0 ? 100 : prev > 0 ? Math.min(100, (cur / prev) * 100) : 0;
        const drop = i === 0 ? 0 : Math.max(0, 100 - stepConv);
        if (!s.is_micro) prev = cur;
        return `
        <tr>
          <td><strong>${esc(s.label)}</strong>${s.is_micro ? ' <span class="pill pill-info">micro</span>' : ''}</td>
          <td class="num">${fmtInt(cur)}</td>
          <td class="num">${fmtPct(fromTop, 1)}</td>
          <td class="num">${fmtPct(stepConv, 1)}</td>
          <td class="num" style="color:${drop > 45 ? '#fca5a5' : 'inherit'}">${fmtPct(drop, 1)}</td>
        </tr>`;
      })
      .join('');

    // Search variant comparison
    const vc = state.data.funnel_search.search.variant_comparison;
    const ctrl = vc.find((v) => v.variant === 'control') || {};
    const treat = vc.find((v) => v.variant === 'treatment') || {};
    makeChart('chart-sr-variant', {
      type: 'bar',
      data: {
        labels: ['Zero-Result %', 'Search CTR %', 'Abandonment %', 'Search→Bag %', 'Search→Order %'],
        datasets: [
          { label: 'Control (Lexical)', data: [ctrl.zero_result_rate_pct, ctrl.search_ctr_pct, ctrl.abandonment_rate_pct, ctrl.search_to_bag_pct, ctrl.search_to_order_pct], backgroundColor: C.slate },
          { label: 'Treatment (Synonym)', data: [treat.zero_result_rate_pct, treat.search_ctr_pct, treat.abandonment_rate_pct, treat.search_to_bag_pct, treat.search_to_order_pct], backgroundColor: C.teal },
        ],
      },
      options: { scales: { y: { ticks: { callback: (v) => `${v}%` } } } },
    });

    renderSearchSimulator();
    renderTopQueriesTable();

    document.querySelector('#table-zero-queries tbody').innerHTML = state.data.funnel_search.search.zero_result_queries
      .map(
        (z) => `
      <tr>
        <td><code>${esc(z.query)}</code></td>
        <td class="num">${z.volume}</td>
        <td class="num" style="color:#fca5a5">${z.zero_result_hits}</td>
        <td class="num">${fmtPct(z.abandonment_pct, 1)}</td>
        <td><button type="button" class="btn btn-secondary btn-xs btn-try-q" data-q="${esc(z.query)}">Simulate</button></td>
      </tr>`
      )
      .join('');
    document.querySelectorAll('.btn-try-q').forEach((b) => {
      b.addEventListener('click', () => {
        document.getElementById('sim-search-input').value = b.dataset.q;
        renderSearchSimulator();
        document.getElementById('sim-search-input').scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    });
  }

  function renderTopQueriesTable() {
    const q = (document.getElementById('search-top-queries').value || '').trim().toLowerCase();
    let rows = state.data.funnel_search.search.top_queries.filter((r) => !q || r.query.toLowerCase().includes(q));
    rows = applySort('table-top-queries', rows);
    document.querySelector('#table-top-queries tbody').innerHTML = rows
      .map(
        (r) => `
      <tr>
        <td><code>${esc(r.query)}</code></td>
        <td class="num">${r.volume}</td>
        <td class="num" style="color:${r.zero_result_hits > 0 ? '#fca5a5' : 'inherit'}">${r.zero_result_hits}</td>
        <td class="num">${fmtPct(r.ctr_pct, 1)}</td>
        <td class="num">${fmtPct(r.abandonment_pct, 1)}</td>
        <td class="num">${fmtPct(r.order_cvr_pct, 1)}</td>
      </tr>`
      )
      .join('');
  }

  function renderSearchSimulator() {
    const query = (document.getElementById('sim-search-input').value || '').trim().toLowerCase();
    const variant = state.simSearchVariant;
    const catalog = state.data.feedback_catalog.catalog;
    const synDict = state.data.funnel_search.search.synonym_dictionary;

    let tokens = query ? query.split(/\s+/).filter(Boolean) : [];
    let expanded = false;
    let mappedTokens = [];

    if (variant === 'treatment' && query) {
      synDict.forEach((entry) => {
        const uq = entry.user_query.toLowerCase();
        if (query.includes(uq) || uq.includes(query)) {
          expanded = true;
          mappedTokens = mappedTokens.concat(entry.mapped_catalog_tokens.map((t) => t.toLowerCase()));
        }
      });
    }

    const searchTerms = expanded ? Array.from(new Set(mappedTokens)) : tokens;
    const matches = query
      ? catalog.filter((p) => {
          const hay = `${p.title} ${p.subtitle} ${p.brand} ${p.category_name} ${p.subcategory} ${p.occasion} ${p.fabric} ${p.primary_color} ${p.search_tags}`.toLowerCase();
          return expanded
            ? searchTerms.some((tok) => hay.includes(tok))
            : tokens.every((tok) => hay.includes(tok));
        })
      : catalog.slice(0, 8);

    const metaEl = document.getElementById('sim-search-meta');
    if (variant === 'control') {
      metaEl.innerHTML = `<strong>Control (Strict Lexical):</strong> Query <code>${esc(query || '(all)')}</code> returned <strong>${matches.length} SKU(s)</strong>.${matches.length === 0 ? ' <span class="pill pill-crit">Zero-Result Recovery Triggered</span>' : ''}`;
    } else {
      metaEl.innerHTML = `<strong>Treatment (Synonym Expansion):</strong> Query <code>${esc(query || '(all)')}</code> returned <strong>${matches.length} SKU(s)</strong>${expanded ? ` via tokens: ${mappedTokens.slice(0, 6).map((t) => `<code>${esc(t)}</code>`).join(' ')}` : ''}.`;
    }

    const grid = document.getElementById('sim-search-results');
    if (!matches.length) {
      grid.innerHTML = '<div class="sku-card" style="grid-column:1/-1;border-color:var(--accent-rose);"><strong>0 exact lexical matches</strong><span class="sku-meta">Switch to Treatment (Synonym) above to see how semantic query expansion rescues this query.</span></div>';
      return;
    }
    grid.innerHTML = matches
      .slice(0, 8)
      .map(
        (p) => `
      <div class="sku-card">
        <span class="sku-meta"><code>${esc(p.sku)}</code> &bull; ${esc(p.category_name)}</span>
        <strong>${esc(p.title)}</strong>
        <div class="sku-meta">${fmtInr(p.price, false)} &bull; ${esc(p.fit_profile)} &bull; Rating ${p.avg_rating.toFixed(1)}</div>
      </div>`
      )
      .join('');
  }

  // --- TAB C ---
  function renderExperiments() {
    const exps = state.data.experiments.experiments;
    document.getElementById('exp-selector').innerHTML = exps
      .map((e) => {
        const cls = e.decision_classification.includes('Supported')
          ? 'pill-win'
          : e.is_adequately_powered
          ? 'pill-warn'
          : 'pill-crit';
        return `
        <button type="button" class="exp-tab ${e.key === state.activeExpKey ? 'active' : ''}" data-key="${esc(e.key)}">
          <strong>${esc(e.name)}</strong>
          <span class="pill ${cls}">${esc(e.decision_classification)}</span>
        </button>`;
      })
      .join('');

    document.querySelectorAll('#exp-selector .exp-tab').forEach((b) => {
      b.addEventListener('click', () => {
        state.activeExpKey = b.dataset.key;
        renderExperiments();
      });
    });

    const exp = exps.find((e) => e.key === state.activeExpKey) || exps[0];
    const pm = exp.primary_metric_summary;
    const ss = exp.sample_sizes || {};
    document.getElementById('exp-detail-header').innerHTML = `
      <div><strong>Hypothesis:</strong> ${esc(exp.hypothesis)}</div>
      <div style="margin-top:6px;color:var(--text-secondary);"><strong>Decision Recommendation:</strong> ${esc(exp.decision_recommendation)}</div>
      <div style="margin-top:6px;font-family:var(--font-mono);font-size:11.5px;color:var(--text-muted);">Sample: Control ${ss.control_users ?? '—'} / Treatment ${ss.treatment_users ?? '—'} (${ss.total_exposed ?? '—'} total) &bull; Target ${exp.target_sample_size} (${exp.sample_adequacy_pct}% adequately powered) &bull; Rev: ${fmtInr(ss.control_revenue_inr || 0)} vs ${fmtInr(ss.treatment_revenue_inr || 0)}</div>`;

    document.getElementById('exp-kpi-row').innerHTML = `
      <div class="sim-stat"><span class="sim-label">Primary Metric</span><span style="font-size:13px;font-weight:600">${esc(pm.metric_label)}</span></div>
      <div class="sim-stat"><span class="sim-label">Control → Treatment</span><span class="sim-value" style="font-size:15px">${fmtPct(pm.control_rate_pct, 2)} &rarr; ${fmtPct(pm.treatment_rate_pct, 2)}</span></div>
      <div class="sim-stat"><span class="sim-label">Absolute Lift (95% CI)</span><span class="sim-value ${pm.statistically_significant ? 'accent-teal' : 'accent-gold'}" style="font-size:15px">${pm.absolute_lift_pct >= 0 ? '+' : ''}${pm.absolute_lift_pct.toFixed(2)} pp</span></div>
      <div class="sim-stat"><span class="sim-label">Two-Tailed p-value</span><span class="sim-value" style="font-size:15px">p = ${pm.p_value.toFixed(4)} (Z=${pm.z_score})</span></div>`;

    const mb = exp.metrics_breakdown;
    makeChart('chart-exp-metrics', {
      type: 'bar',
      data: {
        labels: mb.map((m) => m.metric_label.replace('Conversion Rate', 'CVR').replace('Rate', '')),
        datasets: [
          { label: 'Control %', data: mb.map((m) => m.control_rate_pct), backgroundColor: C.slate },
          { label: 'Treatment %', data: mb.map((m) => m.treatment_rate_pct), backgroundColor: C.teal },
        ],
      },
      options: { scales: { y: { ticks: { callback: (v) => `${v}%` } } } },
    });

    document.querySelector('#table-exp-breakdown tbody').innerHTML = mb
      .map(
        (m) => `
      <tr>
        <td><strong>${esc(m.metric_label)}</strong>${m.is_primary ? ' <span class="pill pill-info">Primary</span>' : ''}</td>
        <td class="num">${fmtPct(m.control_rate_pct, 2)}</td>
        <td class="num">${fmtPct(m.treatment_rate_pct, 2)}</td>
        <td class="num">${m.absolute_lift_pct >= 0 ? '+' : ''}${m.absolute_lift_pct.toFixed(2)} pp</td>
        <td class="num">[${m.ci_95_low_pct.toFixed(1)}, ${m.ci_95_high_pct.toFixed(1)}]</td>
        <td class="num" style="color:${m.statistically_significant ? '#5eead4' : 'inherit'}">${m.p_value.toFixed(4)}</td>
      </tr>`
      )
      .join('');

    updatePowerCalc();
  }

  function updatePowerCalc() {
    const p1 = parseFloat(document.getElementById('pwr-base').value) / 100;
    const mde = parseFloat(document.getElementById('pwr-mde').value) / 100;
    const traffic = parseFloat(document.getElementById('pwr-traffic').value);
    const p2 = Math.min(0.99, p1 + mde);
    document.getElementById('pwr-base-val').textContent = `${(p1 * 100).toFixed(1)}%`;
    document.getElementById('pwr-mde-val').textContent = `+${(mde * 100).toFixed(1)} pp`;
    document.getElementById('pwr-traffic-val').textContent = `${Math.round(traffic)}`;

    const zA = 1.96;
    const zB = 0.84;
    const pBar = (p1 + p2) / 2;
    const nArm = Math.ceil(
      Math.pow(zA * Math.sqrt(2 * pBar * (1 - pBar)) + zB * Math.sqrt(p1 * (1 - p1) + p2 * (1 - p2)), 2) /
        Math.pow(p2 - p1, 2)
    );
    const total = nArm * 2;
    const days = Math.ceil(total / Math.max(1, traffic));
    document.getElementById('pwr-target').textContent = `${(p2 * 100).toFixed(1)}%`;
    document.getElementById('pwr-per-arm').textContent = fmtInt(nArm);
    document.getElementById('pwr-total').textContent = fmtInt(total);
    document.getElementById('pwr-days').textContent = `${days} days`;
  }

  // --- TAB D ---
  function renderFeedback() {
    const fb = state.data.feedback_catalog.feedback;
    const ai = fb.genai_intelligence;

    makeChart('chart-fb-sentiment', {
      type: 'doughnut',
      data: {
        labels: fb.summary.sentiment_distribution.map((s) => s.sentiment),
        datasets: [{ data: fb.summary.sentiment_distribution.map((s) => s.count), backgroundColor: [C.teal, C.gold, C.rose], borderColor: '#101420', borderWidth: 2 }],
      },
    });
    makeChart('chart-fb-fit', {
      type: 'doughnut',
      data: {
        labels: fb.summary.fit_consensus.map((f) => f.fit_verdict),
        datasets: [{ data: fb.summary.fit_consensus.map((f) => f.count), backgroundColor: [C.rose, C.teal, C.sapphire], borderColor: '#101420', borderWidth: 2 }],
      },
    });
    makeChart('chart-fb-complaints', {
      type: 'bar',
      data: {
        labels: fb.complaint_categories.map((c) => c.category),
        datasets: [{ label: 'Reviews', data: fb.complaint_categories.map((c) => c.count), backgroundColor: 'rgba(224,90,71,0.78)' }],
      },
      options: { indexAxis: 'y' },
    });

    document.getElementById('genai-mode-badge').textContent = ai.provider_status;
    document.getElementById('genai-exec-summary').textContent = ai.executive_summary;
    document.getElementById('pain-points-grid').innerHTML = ai.recurring_pain_points
      .map((pp) => {
        const cls = pp.severity === 'Critical' ? 'pill-crit' : pp.severity === 'High' ? 'pill-warn' : 'pill-info';
        return `
        <article class="pain-card">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <span class="pill ${cls}">${esc(pp.severity)}</span>
            <span style="font-family:var(--font-mono);font-size:11px;color:var(--text-muted)">${pp.record_count} recs • ${esc(pp.linked_roadmap_jira)}</span>
          </div>
          <h3>${esc(pp.complaint_category)}</h3>
          <p style="margin:0;color:var(--text-secondary)">${esc(pp.issue_summary)}</p>
          <p style="margin:6px 0 0;"><strong>Recommended Fix:</strong> ${esc(pp.recommended_product_change)}</p>
          <ul class="quote-list">
            ${pp.supporting_records.slice(0, 2).map((r) => `<li><code>${esc(r.review_id)}</code> (<code>${esc(r.product_sku)}</code>, ${r.rating}★): &ldquo;${esc(r.verbatim_quote)}&rdquo;</li>`).join('')}
          </ul>
        </article>`;
      })
      .join('');

    renderReviewsTable();
  }

  function renderReviewsTable() {
    const sent = document.getElementById('fb-filter-sentiment').value;
    const fit = document.getElementById('fb-filter-fit').value;
    const comp = document.getElementById('fb-filter-complaint').value;
    const q = (document.getElementById('fb-search-text').value || '').trim().toLowerCase();
    const rows = state.data.feedback_catalog.feedback.reviews.filter((r) => {
      if (sent !== 'ALL' && r.sentiment !== sent) return false;
      if (fit !== 'ALL' && r.fit_feedback !== fit) return false;
      if (comp !== 'ALL' && r.complaint_category !== comp) return false;
      if (q && !`${r.id} ${r.product_sku} ${r.title} ${r.comment_text}`.toLowerCase().includes(q)) return false;
      return true;
    });
    document.querySelector('#table-reviews tbody').innerHTML = rows
      .map(
        (r) => `
      <tr>
        <td><code>${esc(r.id)}</code></td>
        <td><code>${esc(r.product_sku)}</code></td>
        <td>${esc(r.persona_segment)}</td>
        <td class="num">${r.rating}★</td>
        <td>${esc(r.sentiment)}</td>
        <td>${esc(r.fit_feedback)}</td>
        <td>${esc(r.complaint_category)}</td>
        <td style="max-width:340px;font-size:12px;color:var(--text-secondary)">${esc(r.comment_text)}</td>
      </tr>`
      )
      .join('');
  }

  // --- TAB E ---
  function renderCatalogAndRoadmap() {
    renderCatalogTable();
    renderRoadmapTable();
    updateRiceCalc();
  }

  function renderCatalogTable() {
    const q = (document.getElementById('search-catalog').value || '').trim().toLowerCase();
    let rows = state.data.feedback_catalog.catalog.filter(
      (p) => !q || `${p.sku} ${p.title} ${p.category_name} ${p.fabric}`.toLowerCase().includes(q)
    );
    rows = applySort('table-catalog', rows);
    document.querySelector('#table-catalog tbody').innerHTML = rows
      .map(
        (p) => `
      <tr>
        <td><code>${esc(p.sku)}</code></td>
        <td><strong>${esc(p.title)}</strong></td>
        <td>${esc(p.category_name)}</td>
        <td class="num">${fmtInr(p.price, false)}</td>
        <td>${esc(p.fit_profile)}</td>
        <td class="num" style="color:${p.runs_small_pct >= 40 ? '#fca5a5' : 'inherit'}">${fmtPct(p.runs_small_pct, 1)}</td>
        <td class="num">${p.avg_rating.toFixed(2)}</td>
        <td class="num">${p.review_count}</td>
        <td class="num">${fmtPct(p.return_rate_pct, 1)}</td>
      </tr>`
      )
      .join('');
  }

  function renderRoadmapTable() {
    let rows = state.data.roadmap_sql.roadmap_items.filter(
      (it) => state.roadmapStatus === 'ALL' || it.status === state.roadmapStatus
    );
    rows = applySort('table-roadmap', rows);
    document.querySelector('#table-roadmap tbody').innerHTML = rows
      .map((it) => {
        const cls = it.status === 'Shipped' ? 'pill-win' : it.status === 'In Progress' ? 'pill-warn' : 'pill-info';
        return `
        <tr>
          <td><code>${esc(it.jira_key)}</code></td>
          <td><strong>${esc(it.title)}</strong></td>
          <td><span class="pill ${cls}">${esc(it.status)}</span></td>
          <td>${esc(it.sprint)}</td>
          <td class="num">${fmtInt(it.reach_score)}</td>
          <td class="num">${it.impact_score.toFixed(2)}</td>
          <td class="num">${it.confidence_pct}%</td>
          <td class="num">${it.effort_person_weeks.toFixed(1)}w</td>
          <td class="num"><strong>${fmtInt(it.rice_score)}</strong></td>
        </tr>`;
      })
      .join('');
  }

  function updateRiceCalc() {
    const r = parseFloat(document.getElementById('rice-r').value);
    const i = parseFloat(document.getElementById('rice-i').value);
    const c = parseFloat(document.getElementById('rice-c').value);
    const e = parseFloat(document.getElementById('rice-e').value);
    document.getElementById('rice-r-val').textContent = fmtInt(r);
    document.getElementById('rice-i-val').textContent = i.toFixed(2);
    document.getElementById('rice-c-val').textContent = `${c}%`;
    document.getElementById('rice-e-val').textContent = `${e.toFixed(1)}w`;

    const score = (r * i * (c / 100)) / e;
    const allScores = state.data.roadmap_sql.roadmap_items.map((x) => x.rice_score);
    const rank = allScores.filter((s) => s > score).length + 1;
    document.getElementById('rice-score-out').textContent = fmtInt(score);
    document.getElementById('rice-rank-out').textContent = `#${rank} of ${allScores.length + 1}`;
  }

  // --- TAB F ---
  function renderSqlStudio() {
    renderActiveSql();
    renderTableauView();

    document.getElementById('governance-list').innerHTML = state.data.roadmap_sql.governance_caveats
      .map((c) => `<li>${esc(c)}</li>`)
      .join('');

    document.getElementById('deliverables-list').innerHTML = state.data.metadata.downloads
      .map(
        (d) => `
      <a class="deliverable-card" href="${esc(d.href)}" target="_blank" rel="noopener">
        <span class="deliv-badge">${esc(d.format)}</span>
        <div><strong>${esc(d.label)}</strong></div>
      </a>`
      )
      .join('');

    document.querySelector('#table-lineage tbody').innerHTML = state.data.metadata.table_lineage
      .map(
        (t) => `
      <tr>
        <td><span class="pill pill-info">${esc(t.layer)}</span></td>
        <td><code>${esc(t.name)}</code></td>
        <td class="num">${t.rows === null ? 'SQL View' : fmtInt(t.rows)}</td>
        <td>${esc(t.description)}</td>
      </tr>`
      )
      .join('');
  }

  function renderDynamicTable(tableId, columns, rows) {
    const tbl = document.getElementById(tableId);
    tbl.querySelector('thead').innerHTML = `<tr>${columns.map((c) => `<th>${esc(c)}</th>`).join('')}</tr>`;
    tbl.querySelector('tbody').innerHTML = rows
      .map((r) => `<tr>${columns.map((c) => `<td>${esc(r[c] ?? '')}</td>`).join('')}</tr>`)
      .join('');
  }

  function renderActiveSql() {
    const q = state.data.roadmap_sql.sql_queries.find((x) => x.key === state.activeSqlKey);
    if (!q) return;
    document.getElementById('sql-query-desc').textContent = `${q.description} (${q.row_count} rows)`;
    document.getElementById('sql-query-code').textContent = q.sql;
    renderDynamicTable('table-sql-result', q.columns, q.rows);
  }

  function renderTableauView() {
    const v = state.data.roadmap_sql.tableau_views.find((x) => x.name === state.activeTableauView);
    if (!v) return;
    document.getElementById('tableau-view-desc').textContent = `${v.description} (showing ${v.row_count} rows)`;
    renderDynamicTable('table-tableau-result', v.columns, v.rows);
  }

  // --- Sorting ---
  function applySort(tableId, rows) {
    const s = state.sorts[tableId];
    if (!s) return rows;
    return [...rows].sort((a, b) => {
      const va = a[s.key];
      const vb = b[s.key];
      if (typeof va === 'number' && typeof vb === 'number') return s.dir === 'asc' ? va - vb : vb - va;
      return s.dir === 'asc'
        ? String(va ?? '').localeCompare(String(vb ?? ''))
        : String(vb ?? '').localeCompare(String(va ?? ''));
    });
  }

  function wireSortableTables() {
    document.querySelectorAll('table.sortable').forEach((tbl) => {
      const id = tbl.id;
      tbl.querySelectorAll('thead th[data-sort]').forEach((th) => {
        th.addEventListener('click', () => {
          const key = th.dataset.sort;
          const prev = state.sorts[id];
          state.sorts[id] = { key, dir: prev && prev.key === key && prev.dir === 'desc' ? 'asc' : 'desc' };
          if (id === 'table-top-queries') renderTopQueriesTable();
          else if (id === 'table-catalog') renderCatalogTable();
          else if (id === 'table-roadmap') renderRoadmapTable();
        });
      });
    });
  }

  // --- Exports & Modal ---
  function downloadBlob(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function toCsv(headers, rows) {
    const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    return [headers.map(cell).join(','), ...rows.map((r) => r.map(cell).join(','))].join('\n');
  }

  function renderMethodologyModal() {
    const m = state.data.metadata;
    const exp = state.data.experiments;
    const rm = state.data.roadmap_sql;
    document.getElementById('methodology-modal-body').innerHTML = `
      <h3>Synthetic Data &amp; Static Snapshot Notice</h3>
      <p>${esc(m.synthetic_data_notice)}</p>
      <h3>Experimentation Statistical Engine</h3>
      <p>${esc(exp.statistical_method_note)}</p>
      <h3>RICE Prioritization Formula</h3>
      <p><code>${esc(rm.roadmap_formula)}</code></p>
      <h3>Feedback Synthesis &amp; Privacy</h3>
      <p>All buyer names, emails, and user IDs are stripped. Pain-point synthesis runs the deterministic SQL evidence engine referencing verified <code>rev_xxx</code> records.</p>`;
  }

  function switchTab(tab) {
    state.activeTab = tab;
    document.querySelectorAll('.tab-btn').forEach((b) => {
      const active = b.dataset.tab === tab;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('.tab-panel').forEach((p) => {
      p.hidden = p.id !== `tab-${tab}`;
      p.classList.toggle('active', p.id === `tab-${tab}`);
    });
    renderActiveTab();
  }

  function renderActiveTab() {
    if (!state.data) return;
    if (state.activeTab === 'overview') renderOverview();
    else if (state.activeTab === 'funnel') renderFunnelAndSearch();
    else if (state.activeTab === 'experiments') renderExperiments();
    else if (state.activeTab === 'feedback') renderFeedback();
    else if (state.activeTab === 'catalog') renderCatalogAndRoadmap();
    else if (state.activeTab === 'sql') renderSqlStudio();
  }

  function refreshAll() {
    renderKPIs();
    renderActiveTab();
  }

  function wireEvents() {
    document.getElementById('filter-device').addEventListener('change', (e) => { state.filters.device = e.target.value; refreshAll(); });
    document.getElementById('filter-channel').addEventListener('change', (e) => { state.filters.channel = e.target.value; refreshAll(); });
    document.getElementById('filter-variant').addEventListener('change', (e) => { state.filters.variant = e.target.value; refreshAll(); });
    document.getElementById('btn-reset-filters').addEventListener('click', () => {
      state.filters = { device: 'ALL', channel: 'ALL', variant: 'ALL' };
      document.getElementById('filter-device').value = 'ALL';
      document.getElementById('filter-channel').value = 'ALL';
      document.getElementById('filter-variant').value = 'ALL';
      refreshAll();
    });

    document.querySelectorAll('.tab-btn').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));

    document.querySelectorAll('#sim-search-variant .toggle-btn').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll('#sim-search-variant .toggle-btn').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        state.simSearchVariant = b.dataset.variant;
        renderSearchSimulator();
      });
    });
    document.getElementById('sim-search-input').addEventListener('input', renderSearchSimulator);
    document.getElementById('search-top-queries').addEventListener('input', renderTopQueriesTable);

    ['pwr-base', 'pwr-mde', 'pwr-traffic'].forEach((id) => document.getElementById(id).addEventListener('input', updatePowerCalc));
    ['fb-filter-sentiment', 'fb-filter-fit', 'fb-filter-complaint', 'fb-search-text'].forEach((id) => {
      document.getElementById(id).addEventListener(id === 'fb-search-text' ? 'input' : 'change', renderReviewsTable);
    });
    document.getElementById('search-catalog').addEventListener('input', renderCatalogTable);
    ['rice-r', 'rice-i', 'rice-c', 'rice-e'].forEach((id) => document.getElementById(id).addEventListener('input', updateRiceCalc));

    document.querySelectorAll('#roadmap-status-filter .toggle-btn').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll('#roadmap-status-filter .toggle-btn').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        state.roadmapStatus = b.dataset.status;
        renderRoadmapTable();
      });
    });

    document.getElementById('sql-query-select').addEventListener('change', (e) => {
      state.activeSqlKey = e.target.value;
      renderActiveSql();
    });
    document.getElementById('btn-export-active-sql').addEventListener('click', () => {
      const q = state.data.roadmap_sql.sql_queries.find((x) => x.key === state.activeSqlKey);
      if (!q) return;
      downloadBlob(`threadline_${q.key}.csv`, toCsv(q.columns, q.rows.map((r) => q.columns.map((c) => r[c]))), 'text/csv;charset=utf-8');
    });

    // Export menu
    const tgl = document.getElementById('btn-export-toggle');
    const menu = document.getElementById('export-menu');
    tgl.addEventListener('click', (e) => {
      e.stopPropagation();
      menu.hidden = !menu.hidden;
      tgl.setAttribute('aria-expanded', String(!menu.hidden));
    });
    document.addEventListener('click', () => { menu.hidden = true; tgl.setAttribute('aria-expanded', 'false'); });

    document.getElementById('btn-export-funnel-csv').addEventListener('click', () => {
      const fn = getFilteredFunnel();
      const rows = state.data.funnel_search.funnel_steps_meta.map((s) => [s.label, s.event_name, fn.steps[s.event_name] || 0]);
      downloadBlob('threadline_filtered_funnel.csv', toCsv(['Step', 'Event', 'Sessions'], rows), 'text/csv;charset=utf-8');
    });
    document.getElementById('btn-export-search-csv').addEventListener('click', () => {
      const rows = state.data.funnel_search.search.top_queries.map((q) => [q.query, q.volume, q.zero_result_hits, q.ctr_pct, q.abandonment_pct, q.order_cvr_pct]);
      downloadBlob('threadline_search_queries.csv', toCsv(['Query', 'Volume', 'Zero Results', 'CTR %', 'Abandon %', 'Order CVR %'], rows), 'text/csv;charset=utf-8');
    });
    document.getElementById('btn-export-roadmap-csv').addEventListener('click', () => {
      const rows = state.data.roadmap_sql.roadmap_items.map((r) => [r.jira_key, r.title, r.status, r.sprint, r.reach_score, r.impact_score, r.confidence_pct, r.effort_person_weeks, r.rice_score]);
      downloadBlob('threadline_rice_roadmap.csv', toCsv(['Jira', 'Title', 'Status', 'Sprint', 'Reach', 'Impact', 'Conf %', 'Effort', 'RICE'], rows), 'text/csv;charset=utf-8');
    });
    document.getElementById('btn-export-brief-md').addEventListener('click', () => {
      downloadBlob('THREADLINE_Methodology_Brief.md', state.data.roadmap_sql.methodology_markdown, 'text/markdown;charset=utf-8');
    });

    const modal = document.getElementById('methodology-modal');
    document.getElementById('btn-open-methodology').addEventListener('click', () => { modal.hidden = false; });
    document.getElementById('btn-close-modal').addEventListener('click', () => { modal.hidden = true; });
    modal.addEventListener('click', (e) => { if (e.target === modal) modal.hidden = true; });

    wireSortableTables();
  }

  async function boot() {
    const loadState = document.getElementById('load-state');
    try {
      initChartDefaults();
      state.data = await loadAllData();
      loadState.remove();
      initHeaderAndFilters();
      renderMethodologyModal();
      wireEvents();
      refreshAll();
    } catch (err) {
      loadState.classList.add('error');
      loadState.textContent = `Failed to load static snapshot data: ${err.message}`;
      console.error(err);
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
