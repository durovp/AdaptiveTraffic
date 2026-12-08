'use strict';
const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const labels = {
  FIXED: 'FIXED',
  QUEUE_ONLY: 'QUEUE ONLY',
  ADAPTIVE: 'ADAPTIVE V1',
  ADAPTIVE_V2: 'ADAPTIVE V2'
};
const colors = {
  FIXED: '#8FA6C4',
  QUEUE_ONLY: '#DFAE4E',
  ADAPTIVE: '#4CB8D9',
  ADAPTIVE_V2: '#3B82F6'
};
const metricLabels = {
  mean_wait: 'Среднее ожидание, с',
  p95_wait: 'P95 ожидания, с',
  mean_queue: 'Средняя очередь, авто',
  max_queue: 'Максимальная очередь, авто',
  total_clearing_time: 'Полное время, с',
  number_of_switches: 'Переключения',
  transition_time_fraction: 'Доля переходов',
  average_green_duration: 'Средний зелёный, с'
};
const directions = ['NORTH', 'SOUTH', 'EAST', 'WEST'];
const pageNames = {
  home: 'Обзор',
  simulator: 'Симулятор',
  compare: 'Сравнение',
  laboratory: 'Лаборатория',
  results: 'Результаты',
  how: 'Как это работает',
  hardware: 'Физический макет',
  about: 'О проекте'
};
const sessions = {
  sim: null,
  compare: null
};
let hardware;
let project, scenarios, reference, page = 'home',
  job = null,
  pollTimer = null;
const escapeHTML = s => String(s).replace(/[&<>"']/g, c => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
} [c]));
const n = (v, digits = 1) => v == null ? '—' : Number(v).toLocaleString('ru-RU', {
  minimumFractionDigits: digits,
  maximumFractionDigits: digits
});
function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.hidden = true, 7500);
}
async function api(path, body, method, extraHeaders = {}) {
  const r = await fetch(path, {
    method: method || (body === undefined ? 'GET' : 'POST'),
    headers: {...(body === undefined ? {} : {'Content-Type':'application/json'}), ...extraHeaders},
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  if (!r.ok) {
    let data;
    try {
      data = await r.json();
    } catch {
      throw Error(`Ошибка сервера: ${r.status}`);
    }
    let detail = data.detail;
    if (Array.isArray(detail)) detail = detail.map(e => `${e.loc.slice(1).join('.')}: ${e.msg}`).join('; ');
    throw Error(detail || `Ошибка ${r.status}`);
  }
  return r.json();
}

function listen(selector, event, fn) {
  $(selector).addEventListener(event, e => Promise.resolve().then(() => fn(e)).catch(e => toast(e.message)));
}

function modeForPage() {
  return page === 'compare' ? 'compare' : 'sim';
}

function navigate() {
  const hash = location.hash.slice(1);
  page = pageNames[hash] ? hash : 'home';
  for (const mode of Object.keys(sessions))
    if (sessions[mode] && !(hardware?.active && hardware.mode===mode)) sessions[mode].running = false;
  $$('.page').forEach(p => p.hidden = p.id !== page);
  $$('nav a').forEach(a => a.classList.toggle('active', a.dataset.page === page));
  $('#breadcrumb').textContent = `Рабочая область / ${pageNames[page]}`;
  if (page === 'simulator' && !sessions.sim) createSession('sim').catch(e => toast(e.message));
  if (page === 'compare' && !sessions.compare) createSession('compare').catch(e => toast(e.message));
  Object.keys(sessions).forEach(updateStatus);
  window.scrollTo(0, 0);
}

function selectedControllers(prefix) {
  return $$(`#${prefix}-controllers input:checked`).map(x => x.value);
}

function readSpec(prefix) {
  return {
    scenario: $(`#${prefix}-scenario`).value,
    seed: Number($(`#${prefix}-seed`).value),
    duration: Number($(`#${prefix}-duration`).value),
    controllers: prefix === 'sim' ? [$('#sim-controller').value] : selectedControllers(prefix),
    custom_rates: $$(`#${prefix}-custom input`).map(x => Number(x.value)),
    interactive: prefix !== 'lab'
  };
}

function updateScenario(prefix) {
  const name = $(`#${prefix}-scenario`).value;
  $(`#${prefix}-custom`).hidden = name !== 'CUSTOM';
  $(`#${prefix}-description`).textContent = scenarios.find(x => x.name === name)?.description || 'Все семь стандартных сценариев на каждом seed.';
}

function updateStatus(mode) {
  const s = sessions[mode];
  if (!s) return;
  const status = $(`#${mode}-status`);
  status.textContent = s.working ? 'Вычисление…' : s.data.finished ? (s.data.views.every(v => v.completed_successfully) ? 'Завершено' : 'Тайм-аут') : s.running ? `Работает · ×${s.speed}` : 'Пауза';
  $$(`#${mode}-toolbar [data-speed]`).forEach(b => b.classList.toggle('selected', Number(b.dataset.speed) === s.speed));
  updateGlobalStatus();
  updateHome();
}

function setState(element, state) {
  if (element) element.dataset.state = state || 'off';
}

function putText(selector, value) {
  const element = $(selector);
  if (element) element.textContent = value;
}

function updateGlobalStatus() {
  const pill = $('#sim-global');
  if (!pill) return;
  const s = sessions.sim || sessions.compare;
  let text = 'Симуляция: пауза', state = 'off';
  if (s) {
    if (s.working) {
      text = 'Симуляция: вычисление';
      state = 'busy';
    } else if (s.data.finished) {
      const done = s.data.views.every(v => v.completed_successfully);
      text = done ? 'Симуляция: завершена' : 'Симуляция: тайм-аут';
      state = done ? 'ok' : 'warn';
    } else if (s.running) {
      text = `Симуляция: ×${s.speed}`;
      state = 'ok';
    } else {
      state = 'warn';
    }
  }
  pill.textContent = text;
  setState(pill, state);
}

function updateHome() {
  const session = sessions.sim || sessions.compare;
  const view = session?.data?.views?.[0] || null;
  let text = 'Пауза', note = 'поток не запущен', state = 'off';
  if (session) {
    if (session.working) {
      text = 'Вычисление…';
      note = 'запрос к модели';
      state = 'busy';
    } else if (session.data.finished) {
      const done = session.data.views.every(v => v.completed_successfully);
      text = done ? 'Завершено' : 'Тайм-аут';
      note = done ? `t = ${n(session.data.time, 0)} с` : 'прогон не завершён';
      state = done ? 'ok' : 'warn';
    } else if (session.running) {
      text = `Работает · ×${session.speed}`;
      note = `t = ${n(session.data.time, 0)} с`;
      state = 'ok';
    } else {
      note = `t = ${n(session.data.time, 0)} с`;
      state = 'warn';
    }
  }
  const value = $('#stat-simulation');
  if (value) {
    value.textContent = text;
    setState(value, state);
  }
  putText('#stat-simulation-note', note);
  const spec = session?.data?.spec;
  putText('#sys-scenario', spec ? spec.scenario.replaceAll('_', ' ') : '—');
  putText('#sys-seed', spec ? String(spec.seed) : '—');
  putText('#sys-time', view ? `${n(view.time, 0)} с` : '—');
  putText('#sys-controller', view ? labels[view.controller] : '—');
  putText('#sys-switches', view ? String(view.number_of_switches) : '—');
  putText('#viz-state', view ? `${view.phase} · ${n(view.phase_elapsed, 0)} с` : 'нет активной симуляции');
  const canvas = $('#hero-canvas');
  if (canvas) {
    canvas._view = view;
    if (canvas._time !== (view?.time ?? null)) {
      canvas._time = view?.time ?? null;
      canvas._departures = view?.departures || [];
      canvas._animationStart = performance.now();
    }
    canvas._dirty = true;
    if (page === 'home') drawIntersection(canvas, view);
  }
  updateHardwarePage();
}

// Сессия, выведенная на физический макет: именно её автомобили и очереди
// показываются на схеме в разделе «Физический макет».
function hardwareSessionView() {
  if (!hardware || !hardware.mode) return null;
  const session = sessions[hardware.mode];
  if (!session || !session.data) return null;
  return session.data.views.find(v => v.controller === hardware.controller) || null;
}

function updateHardwarePage() {
  const canvas = $('#hw-canvas');
  const view = hardwareSessionView();
  const confirmed = hardware?.serial?.phase || null;
  const requested = hardware?.requested || null;
  const signals = confirmed && typeof hardwareSignals === 'function' ? hardwareSignals(confirmed) : null;
  const requestedSignals = requested && typeof hardwareSignals === 'function' ? hardwareSignals(requested) : null;
  if (canvas) {
    canvas._view = view;
    canvas._options = { signals, requested: requestedSignals };
    if (canvas._time !== (view?.time ?? null)) {
      canvas._time = view?.time ?? null;
      canvas._departures = view?.departures || [];
      canvas._animationStart = performance.now();
    }
    canvas._dirty = true;
    if (page === 'hardware') drawIntersection(canvas, view, canvas._options);
  }
  putText('#hw-time', view ? `${n(view.time, 0)} с` : '—');
  putText('#hw-queue', view ? `${view.queue_NS} / ${view.queue_EW}` : '—');
  putText('#hw-wait', view ? `${n(view.mean_wait)} с` : '—');
  putText('#hw-switches', view ? String(view.number_of_switches) : '—');
  putText('#hw-controller-view', view ? labels[view.controller] : '—');
  putText('#hw-ped-view', view ? (view.pedestrian_request ? 'запрос принят' : 'нет запроса') : '—');
}
window.refreshHardware = updateHardwarePage;
async function createSession(mode, extra = {}, hardwareReset = false) {
  if (!hardwareReset && (hardware?.mode===mode || hardware?.binding)) await hardware.suspend('SAFE — новая симуляция');
  if (sessions[mode]) {
    sessions[mode].running = false;
    await sessions[mode].pending.catch(() => {});
  }
  const spec = {
    ...readSpec(mode),
    ...extra
  };
  const data = await api(mode === 'compare' ? '/api/comparison' : '/api/sessions', spec);
  const old = sessions[mode];
  sessions[mode] = {
    data,
    running: false,
    speed: 1,
    accumulator: 0,
    working: 0,
    pending: Promise.resolve()
  };
  if (old) api(`/api/sessions/${old.data.id}`, undefined, 'DELETE').catch(() => {});
  $(`#${mode}-event-status`).textContent = '';
  render(mode);
  return data;
}

function command(mode, suffix, body = {}, hardwareReset = false) {
  const s = sessions[mode];
  if (!s) return Promise.reject(Error('Сначала создайте симуляцию'));
  s.working++;
  updateStatus(mode);
  s.pending = s.pending.catch(() => {}).then(async () => {
    try {
      if (!hardwareReset && ['restart','finish'].includes(suffix) && (hardware?.mode===mode || hardware?.binding)) await hardware.suspend('SAFE — перезапуск / до конца');
      if (hardware?.active && hardware.mode===mode && suffix==='advance') body={steps:1, expected_revision:s.data.revision};
      const started=performance.now();
      s.data = await api(`/api/sessions/${s.data.id}/${suffix}`, body);
      await hardware?.snapshot(mode,s.data,started);
      if (s.data.finished) s.running = false;
      render(mode);
      return s.data;
    } finally {
      s.working--;
      updateStatus(mode);
    }
  });
  return s.pending;
}

function render(mode) {
  const s = sessions[mode],
    data = s.data,
    container = $(`#${mode}-cards`);
  if (container.dataset.session !== data.id || container.dataset.controllers !== data.views.map(v => v.controller).join(',')) {
    container.dataset.session = data.id;
    container.dataset.controllers = data.views.map(v => v.controller).join(',');
    container.innerHTML = data.views.map(v => `<article class="sim-card panel" data-controller="${v.controller}"><header><strong>${labels[v.controller]}</strong><span class="card-clock"></span></header><div class="card-body"><div class="canvas-wrap"><div class="signal-banner"></div><canvas width="600" height="500" aria-label="Перекрёсток ${labels[v.controller]}"></canvas></div><div class="live-panel"></div></div></article>`).join('');
  }
  data.views.forEach(v => {
    const card = $(`[data-controller="${v.controller}"]`, container);
    $('.card-clock', card).textContent = `${v.scenario} · seed ${v.seed} · ${n(v.time,0)} с`;
    $('.signal-banner', card).textContent = `${v.phase} · ${n(v.phase_elapsed,0)} с`;
    const debug = v.controller_debug;
    const rows = [
      ['N / S', `${v.queues.NORTH} / ${v.queues.SOUTH}`],
      ['E / W', `${v.queues.EAST} / ${v.queues.WEST}`],
      ['Очередь NS / EW', `${v.queue_NS} / ${v.queue_EW}`],
      ['Ожидание NS / EW', `${n(v.wait_NS)} / ${n(v.wait_EW)} с`],
      ['Приоритет NS / EW', `${n(v.priorities.NS)} / ${n(v.priorities.EW)}`],
      ['Проехали / прибыли', `${v.cars_passed} / ${v.cars_generated}`],
      ['По плану / вручную', `${v.cars_planned} / ${v.manual_count}`],
      ['Переключений', v.number_of_switches],
      ['Последнее решение', v.decision],
      ['Последняя причина', v.last_switch_reason]
    ];
    $('.live-panel', card).innerHTML = `<div class="metric-strip"><div class="metric-box"><small>Машин в очереди</small><b>${v.queue_NS+v.queue_EW}</b></div><div class="metric-box"><small>Среднее ожидание</small><b>${n(v.mean_wait)} <em>с</em></b></div><div class="metric-box"><small>P95 ожидания</small><b>${n(v.p95_wait)} <em>с</em></b></div></div><small>Ожидание и P95 считаются по уже обслуженным машинам</small><div class="reason"><small>Почему такое решение</small>${escapeHTML(v.explanation)}</div><div class="live-data">${rows.map(([k,val])=>`<div><span>${k}</span><b>${val}</b></div>`).join('')}</div>${debug?`<div class="v2-data">balanced_load: ${debug.balanced_load_detected?'да':'нет'}<br>ratio: ${n(debug.priority_ratio,2)} · effective_min: ${n(debug.effective_min_green,0)} с<br>приоритет текущей / другой стороны: ${n(debug.current_priority)} / ${n(debug.other_priority)}<br>Снимок решения: t=${n(debug.time,0)} с</div>`:''}<div class="ped-status">Пешеход: ${v.pedestrian_signal==='GREEN'?'можно идти':v.pedestrian_request?'запрос принят, красный':'красный'} · ожидание ${n(v.pedestrian_wait,0)} с</div>`;
    const canvas = $('canvas', card);
    canvas._view = v;
    if (canvas._time !== v.time) {
      canvas._time = v.time;
      canvas._departures = v.departures;
      canvas._animationStart = performance.now();
    }
    drawIntersection(canvas, v);
  });
  const manualBlocked = data.finished || data.time >= data.spec.duration || !data.spec.interactive;
  const section = mode === 'sim' ? '#simulator' : '#compare';
  $$(`${section} [data-jam],${section} [data-inject],${section} [data-pedestrian]`).forEach(b => b.disabled = manualBlocked);
  $$(`#${mode}-toolbar [data-control="start"],#${mode}-toolbar [data-control="finish"]`).forEach(b => b.disabled = data.finished);
  const finished = $(`#${mode}-finished`);
  if (data.finished) {
    const rows = data.results.map(r => ({
      scenario: r.scenario,
      controller: r.controller,
      metrics: {
        ...r,
        ...r.diagnostics
      }
    }));
    finished.innerHTML = `<div class="panel"><h2>${data.views.every(v=>v.completed_successfully)?'Итог симуляции':'Достигнут тайм-аут'}</h2><p class="muted">${data.event_count?'В прогоне был ручной ввод, поэтому это не научный headless-результат.':'Без ручных событий.'} ${data.views.every(v=>v.completed_successfully)?'Все автомобили и пешеходные запросы обслужены.':'Частичные ожидания нельзя использовать для вывода о преимуществе.'}</p><div class="downloads"><a href="/api/sessions/${data.id}/export">Скачать результат (JSON)</a></div>${resultTable(rows)}</div>${chartGrid(rows,'mean_wait')}${comparisonText(data.comparisons)}`;
  } else finished.innerHTML = '';
  updateStatus(mode);
}

function comparisonText(rows) {
  const metric = rows.filter(r => r.metric === 'mean_wait');
  if (!metric.length) return '';
  return `<div class="panel">${metric.map(r=>`<p>${labels[r.controller]} относительно ${labels[r.baseline]}: ${r.improvement_percent===null?'процент не определён (нулевая база)':`${n(r.improvement_percent)}% улучшения среднего ожидания`}. Отрицательное значение — ухудшение.</p>`).join('')}</div>`;
}

function resultTable(rows) {
  const keys = ['mean_wait', 'p95_wait', 'mean_queue', 'max_queue', 'total_clearing_time', 'number_of_switches', 'transition_time_fraction', 'average_green_duration'];
  return `<div class="table-wrap"><table><thead><tr><th>Сценарий / алгоритм</th>${keys.map(k=>`<th>${metricLabels[k]}</th>`).join('')}</tr></thead><tbody>${rows.map(r=>`<tr><td>${r.scenario} / ${labels[r.controller]}</td>${keys.map(k=>`<td>${n(r.metrics[k],k==='transition_time_fraction'?3:2)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}

function chartGrid(rows, metric) {
  const t = theme(), digits = metric === 'transition_time_fraction' ? 3 : 1;
  return `<div class="chart-grid">${[...new Set(rows.map(r=>r.scenario))].map(s=>{
    const records=rows.filter(r=>r.scenario===s),max=Math.max(0.001,...records.map(r=>r.metrics[metric])),height=records.length*32+10;
    return `<article class="panel chart-card"><h3>${s}</h3><svg viewBox="0 0 500 ${height}" role="img" aria-label="${metricLabels[metric]}: ${s}"><line x1="132" y1="6" x2="132" y2="${height-4}" stroke="${t.grid}" stroke-width="1"/>${records.map((r,i)=>{
      const val=r.metrics[metric],width=Math.max(0,val/max*300),y=i*32+6;
      return `<text x="0" y="${y+15}" fill="${t.muted}" font-size="11">${labels[r.controller]}</text><rect x="132" y="${y+4}" width="${width}" height="14" fill="${colors[r.controller]}"/><text x="${138+width}" y="${y+15}" fill="${t.text2}" font-size="11">${n(val,digits)}</text>`;
    }).join('')}</svg><p class="muted small">${metricLabels[metric]} · шкала от нуля</p></article>`;
  }).join('')}</div>`;
}

// Общий рендерер вынесен в intersection.js: одинаковый вид на всех страницах.
const theme = () => IntersectionView.theme();
const drawIntersection = (canvas, view, options) => IntersectionView.draw(canvas, view, options || {});

function drawLoop() {
  const now = performance.now();
  for (const canvas of $$('.page:not([hidden]) canvas')) {
    if (canvas._dirty || now - (canvas._animationStart || 0) < 700) {
      drawIntersection(canvas, canvas._view ?? null, canvas._options || {});
    }
  }
  requestAnimationFrame(drawLoop);
}
window.addEventListener('resize', () => {
  for (const canvas of $$('canvas')) canvas._dirty = true;
});
async function manual(kind, body) {
  const mode = modeForPage();
  const d = await command(mode, kind, body);
  $(`#${mode}-event-status`).textContent = kind === 'pedestrian' ? `Запрос передан в t=${n(d.time,0)} с. Повторный запрос во время пешеходного цикла объединяется.` : `Машины добавлены в t=${n(d.time,0)} с${mode==='compare'?' одинаково всем контроллерам':''}.`;
}
async function handleControl(control) {
  const mode = modeForPage(),
    s = sessions[mode];
  if (!s) return;
  if (control === 'start') {
    s.running = true;
    s.accumulator = 0;
    updateStatus(mode);
  }
  if (control === 'pause') {
    s.running = false;
    if (hardware?.mode===mode || hardware?.binding) await hardware.suspend('SAFE — пауза; для вывода снова синхронизируйте');
    updateStatus(mode);
  }
  if (control === 'restart') {
    s.running = false;
    s.accumulator = 0;
    await command(mode, 'restart', {});
  }
  if (control === 'finish') {
    s.running = false;
    s.accumulator = 0;
    await command(mode, 'finish', {});
    $(`#${mode}-finished`).scrollIntoView({
      behavior: 'smooth',
      block: 'start'
    });
  }
}

function showReference() {
  const cfg = reference.config;
  $('#reference-meta').innerHTML = `<div class="panel-heading"><strong>НЕЗАВИСИМАЯ ПРОВЕРКА / HOLDOUT</strong><span class="chip">${reference.total_runs-reference.incomplete_runs} / ${reference.total_runs} завершены</span></div><p>Seeds ${reference.seeds[0]}–${reference.seeds.at(-1)} · 7 сценариев · 4 контроллера · генерация ${cfg.simulation_duration} с</p><small>Создано: ${escapeHTML(reference.generated_at)}. Выбор на seeds 42–51 завершён до holdout.<br>V2: очередь ≥ ${cfg.v2_busy_queue_threshold}, ratio ≥ ${cfg.v2_balance_ratio}, минимум ${cfg.v2_balanced_min_green} с. Источник: ${escapeHTML(reference.source)}.</small>`;
  $('#reference-charts').innerHTML = chartGrid(reference.metrics, $('#reference-metric').value);
  $('#reference-table').innerHTML = `<div class="panel"><h2>Все показатели holdout</h2>${resultTable(reference.metrics)}</div>`;
}

function labSettings() {
  return Object.fromEntries($$('#advanced-settings input').map(x => [x.name, Number(x.value)]));
}
async function runLab(event) {
  if (event) event.preventDefault();
  const body = {
    ...readSpec('lab'),
    runs: Number($('#lab-runs').value),
    settings: labSettings(),
    pedestrian_times: $('#lab-pedestrians').value.trim() ? $('#lab-pedestrians').value.split(/[\s,;]+/).filter(Boolean).map(Number) : []
  };
  $('#run-lab').disabled = true;
  try {
    const token=$('#lab-admin-token').value.trim();
    job = await api('/api/experiments', body, undefined, token ? {Authorization:`Bearer ${token}`} : {});
    $('#lab-results').innerHTML = '';
    $('#lab-progress').hidden = false;
    $('#lab-error').textContent = '';
    await pollJob();
  } catch (e) {
    $('#run-lab').disabled = false;
    throw e;
  }
}
async function pollJob() {
  clearTimeout(pollTimer);
  try {
    job = await api(`/api/experiments/${job.id}`);
    $('#lab-progress-count').textContent = `${job.done} / ${job.total} запусков`;
    $('#lab-progress-bar').max = job.total;
    $('#lab-progress-bar').value = job.done;
    $('#lab-progress-label').textContent = {
      queued: 'В очереди',
      running: 'Эксперимент выполняется',
      complete: 'Эксперимент завершён',
      error: 'Ошибка эксперимента'
    } [job.status];
    if (job.status === 'complete') {
      $('#run-lab').disabled = false;
      $('#lab-results').innerHTML = `<div class="panel"><h2>Результаты лаборатории</h2><p>${job.completed_runs} завершённых запусков включено в сравнение. Исключённых групп: ${job.exclusions.length}.</p>${job.exclusions.length?`<p>${job.exclusions.map(escapeHTML).join('<br>')}</p>`:''}<div class="downloads">${Object.entries(job.downloads).map(([name,url])=>`<a href="${url}">Скачать ${name}</a>`).join('')}</div><p class="muted small">Папка: ${escapeHTML(job.folder)}</p><label>График<select id="lab-metric">${Object.entries(metricLabels).map(([k,v])=>`<option value="${k}">${v}</option>`).join('')}</select></label></div><div id="lab-chart"></div><div class="panel">${resultTable(job.summary)}</div>`;
      $('#lab-chart').innerHTML = chartGrid(job.summary, 'mean_wait');
      listen('#lab-metric', 'change', () => $('#lab-chart').innerHTML = chartGrid(job.summary, $('#lab-metric').value));
    } else if (job.status === 'error') {
      $('#run-lab').disabled = false;
      $('#lab-error').textContent = job.error;
    } else pollTimer = setTimeout(() => pollJob(), 400);
  } catch (e) {
    $('#run-lab').disabled = false;
    $('#lab-error').textContent = e.message;
  }
}

function initializeHardware() {
  hardware=new HardwareDemo({
    notify:toast,
    pause:mode=> { if (sessions[mode]) { sessions[mode].running=false; updateStatus(mode); } },
    settled:mode=>sessions[mode]?.pending.catch(()=>{}),
    restart:async mode=> {
      if (!sessions[mode]) await createSession(mode,{},true);
      return command(mode,'restart',{},true);
    },
    current:async mode=> {
      const start=performance.now();
      const data=await api(`/api/sessions/${sessions[mode].data.id}`);
      if (performance.now()-start>1500) throw Error('Ответ Python слишком медленный');
      return data;
    },
    start:mode=> { const s=sessions[mode]; s.speed=1; s.accumulator=0; s.running=true; updateStatus(mode); },
    pedestrian:mode=>command(mode,'pedestrian',{})
  });
  $('#hw-support').textContent=window.isSecureContext && navigator.serial ?
    'Браузер поддерживает Web Serial. Порт запрашивается только по кнопке «Подключить Arduino».' :
    'Web Serial недоступен. Откройте страницу по HTTPS или на localhost в Chrome или Chromium на компьютере. Без USB симулятор работает как обычно.';
  listen('#hw-connect','click',async()=> {
    const timings=['yellow','all_red','ped_green','ped_clearance'].map(k=>project.defaults[k]*1000);
    if (JSON.stringify(timings)!==JSON.stringify([3000,1000,10000,3000])) throw Error('Интервалы Python не соответствуют прошивке Protocol 1');
    await hardware.serial.connect();
    hardware.onPortOpen();
  });
  listen('#hw-disconnect','click',()=>hardware.disconnect());
  listen('#hw-stop','click',()=>hardware.suspend('SAFE — безопасное отключение'));
  listen('#hw-check','click',()=>hardware.serial.command('PING'));
  listen('#hw-pedestrian','click',()=>hardware.button());
  listen('#hw-bind','click',()=>hardware.bind($('#hw-source').value,$('#hw-controller').value));
  for (const id of ['hw-source','hw-controller']) listen('#'+id,'change',()=>hardware.suspend('SAFE — выбор изменён; нужна синхронизация'));
  listen('#hw-test','click',async()=> {
    if (!hardware.serial.connected) throw Error('Сначала подключите Arduino');
    await hardware.suspend('SAFE — подготовка теста LED');
    $('#sim-controller').value='FIXED'; $('#sim-scenario').value='BALANCED_LOW'; $('#sim-duration').value=80;
    await createSession('sim',{controllers:['FIXED'],scenario:'BALANCED_LOW',duration:80,pedestrian_times:[5]});
    $('#hw-source').value='sim'; $('#hw-controller').value='FIXED';
    await hardware.bind('sim','FIXED');
    toast('Тест: обычная Python-модель FIXED, 80 с генерации + обслуживание. Проверьте все 14 LED.');
  });
}

async function initialize() {
  [project, scenarios, reference] = await Promise.all([api('/api/project'), api('/api/scenarios'), api('/api/reference-results')]);
  initializeHardware();
  putText('#stat-algorithms', String(project.controllers.length));
  putText('#stat-algorithms-note', project.controllers.map(c => labels[c]).join(' · '));
  $('#lab-auth').hidden=!project.hosting.production;
  if (project.hosting.production) for (const mode of ['sim','compare']) $(`#${mode}-duration`).max=project.hosting.max_duration;
  for (const prefix of ['sim', 'compare', 'lab']) {
    $(`#${prefix}-scenario`).innerHTML = (prefix === 'lab' ? '<option value="ALL">Все 7 сценариев</option>' : '') + scenarios.map(s => `<option value="${s.name}">${s.name.replaceAll('_',' ')}</option>`).join('');
    $(`#${prefix}-scenario`).value = prefix === 'lab' ? 'ALL' : 'NS_HEAVY';
    $(`#${prefix}-custom`).innerHTML = directions.map((d, i) => `<label>${d} · <output>${[12,12,4,4][i]}</output> авто/мин<input aria-label="${d} авто в минуту" type="range" min="0" max="25" step="0.5" value="${[12,12,4,4][i]}"></label>`).join('');
    $$(`#${prefix}-custom input`).forEach(x => x.addEventListener('input', () => $('output', x.parentElement).textContent = x.value));
    listen(`#${prefix}-scenario`, 'change', () => updateScenario(prefix));
    updateScenario(prefix);
    if (prefix !== 'sim') $(`#${prefix}-controllers`).innerHTML = project.controllers.map(c => `<label><input type="checkbox" value="${c}" ${prefix==='lab'||['FIXED','ADAPTIVE_V2'].includes(c)?'checked':''}>${labels[c]}</label>`).join('');
  }
  $('#sim-controller').innerHTML = project.controllers.map(c => `<option value="${c}">${labels[c]}</option>`).join('');
  $('#sim-controller').value = 'ADAPTIVE_V2';
  for (const prefix of ['sim', 'compare']) $(`#${prefix}-injections`).innerHTML = directions.map(d => `<div><span>${d}</span>${[1,5,10].map(count=>`<button data-inject="${d}" data-count="${count}" aria-label="Добавить ${count} ${d}">+${count}</button>`).join('')}</div>`).join('');
  $('#advanced-settings').innerHTML = project.settings.map(k => `<label>${k.toUpperCase()}<input type="number" name="${k}" min="${k==='switch_margin'?0:k==='v2_balance_ratio'?0.01:1}" max="${k==='v2_balance_ratio'?1:600}" step="${['switch_margin','wait_equivalent','v2_busy_queue_threshold','v2_balance_ratio'].includes(k)?0.01:1}" value="${project.defaults[k]}"></label>`).join('');
  $('#reference-metric').innerHTML = Object.entries(metricLabels).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
  $('#wait-equivalent').textContent = project.defaults.wait_equivalent;
  $('#v2-formula').textContent = `both queues ≥ ${project.defaults.v2_busy_queue_threshold}\nmin(priority) / max(priority) ≥ ${project.defaults.v2_balance_ratio}\n→ effective_min_green = ${project.defaults.v2_balanced_min_green} с`;
  $('#v2-formula').style.whiteSpace = 'pre-line';
  $('#parameter-explanations').innerHTML = [
    ['min_green', 'Минимальная длительность зелёного'],
    ['max_green', 'Максимум при спросе другой стороны'],
    ['max_wait', 'Порог защиты долго ожидающей стороны'],
    ['switch_margin', 'Необходимый перевес приоритета']
  ].map(([k, v]) => `<div><h3>${k.toUpperCase()} = ${project.defaults[k]}</h3><p>${v}</p></div>`).join('');
  listen('#sim-form', 'submit', e => {
    e.preventDefault();
    return createSession('sim');
  });
  listen('#compare-form', 'submit', e => {
    e.preventDefault();
    return createSession('compare');
  });
  listen('#sim-controller', 'change', async () => {
    if (sessions.sim) {
      sessions.sim.running = false;
      await command('sim', 'restart', {
        controllers: [$('#sim-controller').value]
      });
    }
  });
  const startDemo = async () => {
    $('#sim-scenario').value = 'NS_HEAVY';
    $('#sim-controller').value = 'ADAPTIVE_V2';
    $('#sim-seed').value = 42;
    $('#sim-duration').value = 180;
    updateScenario('sim');
    await createSession('sim');
    location.hash = 'simulator';
    setTimeout(() => {
      sessions.sim.running = true;
      updateStatus('sim');
      $('#sim-toolbar').scrollIntoView({
        block: 'start'
      });
    }, 0);
  };
  listen('#try-demo', 'click', startDemo);
  listen('#home-run', 'click', startDemo);
  listen('#home-compare', 'click', () => {
    location.hash = 'compare';
  });
  listen('#compare-current', 'click', async () => {
    const source = sessions.sim;
    source.running = false;
    await source.pending;
    const spec = source.data.spec;
    $('#compare-scenario').value = spec.scenario;
    $('#compare-seed').value = spec.seed;
    $('#compare-duration').value = spec.duration;
    $$('#compare-custom input').forEach((x, i) => {
      x.value = spec.custom_rates[i];
      $('output', x.parentElement).textContent = x.value;
    });
    $$('#compare-controllers input').forEach(x => x.checked = ['FIXED', 'ADAPTIVE_V2'].includes(x.value));
    updateScenario('compare');
    await createSession('compare', {
      source_id: source.data.id,
      controllers: ['FIXED', 'ADAPTIVE_V2']
    });
    location.hash = 'compare';
  });
  document.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    let task;
    if (b.dataset.control) task = handleControl(b.dataset.control);
    if (b.dataset.speed) {
      const s = sessions[modeForPage()];
      if (s) {
        if ((hardware?.active || hardware?.binding) && Number(b.dataset.speed)!==1) {
          toast('HARDWARE DEMO MODE: доступна только ×1. Сначала безопасно отключите аппаратный вывод.'); return;
        }
        s.speed = Number(b.dataset.speed);
        updateStatus(modeForPage());
      }
    }
    if (b.dataset.jam) task = manual('inject', {
      directions: b.dataset.jam === 'NS' ? ['NORTH', 'SOUTH'] : ['EAST', 'WEST'],
      count: 10
    });
    if (b.dataset.inject) task = manual('inject', {
      directions: [b.dataset.inject],
      count: Number(b.dataset.count)
    });
    if (b.hasAttribute('data-pedestrian')) task = manual('pedestrian', {});
    if (task) task.catch(e => toast(e.message));
  });
  listen('#lab-form', 'submit', runLab);
  listen('#reset-settings', 'click', () => $$('#advanced-settings input').forEach(x => x.value = project.defaults[x.name]));
  listen('#reference-metric', 'change', showReference);
  listen('#reproduce', 'click', async () => {
    $('#lab-scenario').value = 'ALL';
    $('#lab-runs').value = reference.seeds.length;
    $('#lab-seed').value = reference.seeds[0];
    $('#lab-duration').value = reference.config.simulation_duration;
    $('#lab-pedestrians').value = '';
    $$('#lab-controllers input').forEach(x => x.checked = reference.controllers.includes(x.value));
    $$('#advanced-settings input').forEach(x => x.value = reference.config[x.name]);
    updateScenario('lab');
    location.hash = 'laboratory';
    await runLab();
  });
  for (const id of ['calc-queue', 'calc-wait']) listen(`#${id}`, 'input', () => {
    $('#calc-queue-value').textContent = $('#calc-queue').value;
    $('#calc-wait-value').textContent = $('#calc-wait').value;
    $('#calc-result').textContent = n(Number($('#calc-queue').value) + Number($('#calc-wait').value) / project.defaults.wait_equivalent, 2);
  });
  listen('#stand', 'click', async () => {
    const enabled = document.body.classList.toggle('stand');
    $('#stand').textContent = enabled ? 'Выйти из стенда' : 'Режим стенда';
    try {
      if (enabled && !document.fullscreenElement) await document.documentElement.requestFullscreen();
      else if (!enabled && document.fullscreenElement) await document.exitFullscreen();
    } catch {
      /* CSS stand mode also works without Fullscreen API. */ }
  });
  window.addEventListener('hashchange', navigate);
  showReference();
  updateHome();
  navigate();
  drawLoop();
  let last = performance.now();
  setInterval(() => {
    const now = performance.now(),
      elapsed = Math.min((now - last) / 1000, 1);
    last = now;
    for (const mode of ['sim', 'compare']) {
      const s = sessions[mode];
      if (!s?.running || s.data.finished) continue;
      if (hardware?.binding) continue;
      if (hardware?.active && hardware.mode===mode) {
        if (!s.working && hardware.canStep(mode)) command(mode,'advance',{steps:1}).catch(async e=> {
          s.running=false; await hardware.suspend('DESYNC — '+e.message).catch(()=>{}); toast(e.message);
        });
        continue;
      }
      s.accumulator += elapsed * s.speed;
      if (s.working || s.accumulator < 1) continue;
      const steps = Math.min(Math.floor(s.accumulator), 1000);
      s.accumulator -= steps;
      command(mode, 'advance', {
        steps
      }).catch(e => {
        s.running = false;
        updateStatus(mode);
        toast(e.message);
      });
    }
  }, 100);
}
initialize().catch(e => toast(`Не удалось открыть лабораторию: ${e.message}. Проверьте, что локальный сервер запущен.`));
