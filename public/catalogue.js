const session = document.querySelector('meta[name="session"]').content;
const $ = (id) => document.getElementById(id);
const grid = $('grid');
const status = $('status');
const state = { courses: [], learner: '', q: '', cat: 'All', hideEnrolled: false };

// Canvas-dashboard-style colours for courses without an image
const PALETTE = ['#0374B5', '#2D3B45', '#03893D', '#9E58BD', '#BF32A4', '#D41E00', '#FC5E13', '#127A1B', '#0B9BE3', '#4D3D4D'];
const colourFor = (id) => PALETTE[id % PALETTE.length];

async function call(path, opts = {}) {
  const r = await fetch(path, { ...opts, headers: { Authorization: `Bearer ${session}`, ...(opts.headers || {}) } });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error || `Request failed (${r.status})`);
  return body;
}

function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v;
    else if (k === 'style') Object.assign(n.style, v);
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) n.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) n.append(k);
  return n;
}

function renderChips() {
  const cats = ['All', ...new Set(state.courses.map((c) => c.category).filter(Boolean))];
  $('cats').replaceChildren(
    ...cats.map((cat) =>
      el('button', {
        type: 'button', class: 'chip', 'aria-pressed': String(cat === state.cat),
        onclick: () => { state.cat = cat; renderChips(); render(); },
      }, cat),
    ),
  );
}

function matches(c) {
  if (state.cat !== 'All' && c.category !== state.cat) return false;
  if (state.hideEnrolled && c.enrolled) return false;
  if (!state.q) return true;
  const hay = [c.name, c.code, c.description, c.category, c.term, ...c.teachers].join(' ').toLowerCase();
  return state.q.split(/\s+/).every((w) => hay.includes(w));
}

function card(c) {
  // Course colour always sits underneath, so a missing or broken image still shows a coloured header.
  const img = c.image && el('img', { src: c.image, alt: '', loading: 'lazy', decoding: 'async' });
  if (img) img.addEventListener('error', () => img.remove());
  const hero = el('div', { class: 'hero', style: { background: colourFor(c.id) } },
  img,
  c.category && el('span', { class: 'tag' }, c.category),
  c.enrolled && el('span', { class: 'badge' }, 'Enrolled'));

  const action = c.enrolled
    ? el('a', { class: 'btn success', href: c.url, target: '_top' }, 'Go to course →')
    : el('button', { class: 'btn primary', type: 'button', onclick: (e) => confirmEnrol(c, e.currentTarget) }, 'Enrol');

  return el('li', { class: 'card' },
    hero,
    el('div', { class: 'body' },
      el('h3', {}, c.name),
      el('p', { class: 'code' }, [c.code, c.term].filter(Boolean).join(' · ')),
      c.description && el('p', { class: 'desc' }, c.description),
      c.teachers.length > 0 && el('p', { class: 'meta' }, `Teacher: ${c.teachers.join(', ')}`)),
    el('div', { class: 'foot' }, action));
}

function render() {
  const list = state.courses.filter(matches);
  const total = state.courses.length;
  status.textContent = total
    ? `${list.length} of ${total} course${total === 1 ? '' : 's'} open for self-enrolment`
    : '';
  grid.replaceChildren(
    ...(list.length
      ? list.map(card)
      : [el('li', { class: 'empty' }, total ? 'No courses match your search.' : 'There are no courses open for self-enrolment right now.')]),
  );
}

function toast(msg, { error = false, link } = {}) {
  const t = $('toast');
  t.className = `toast${error ? ' error' : ''}`;
  t.replaceChildren(msg, ...(link ? [' ', el('a', { href: link.href, target: '_top' }, link.text)] : []));
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 6000);
}

function confirmEnrol(course, button) {
  const dlg = $('confirm');
  $('dlgCourse').textContent = course.name;
  $('dlgWho').textContent = state.learner;
  dlg.returnValue = '';
  dlg.showModal();
  dlg.addEventListener('close', async function onClose() {
    dlg.removeEventListener('close', onClose);
    if (dlg.returnValue !== 'ok') return button.focus();
    button.disabled = true;
    button.textContent = 'Enrolling…';
    try {
      const res = await call(`/api/courses/${course.id}/enrol`, { method: 'POST' });
      course.enrolled = true;
      if (res.courseUrl) course.url = res.courseUrl;
      render();
      toast(`You're enrolled in ${course.name}. It's now on your Dashboard.`, { link: { href: course.url, text: 'Open course' } });
    } catch (err) {
      button.disabled = false;
      button.textContent = 'Enrol';
      toast(err.message, { error: true });
    }
  });
}

$('q').addEventListener('input', (e) => { state.q = e.target.value.trim().toLowerCase(); render(); });
$('hideEnrolled').addEventListener('change', (e) => { state.hideEnrolled = e.target.checked; render(); });

(async () => {
  try {
    const data = await call('/api/courses');
    state.courses = data.courses;
    state.learner = data.learner;
    renderChips();
    render();
  } catch (err) {
    status.textContent = err.message;
  }
})();
