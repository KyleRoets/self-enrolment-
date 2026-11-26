// Canvas REST API client: find self-enrol courses and enrol the launching user.
import { config } from './config.js';
import { mockCanvas } from './mock.js';

const { baseUrl, token, accountId } = config.canvas;

async function api(pathOrUrl, { method = 'GET', form, asUser } = {}) {
  const url = new URL(pathOrUrl.startsWith('http') ? pathOrUrl : `${baseUrl}${pathOrUrl}`);
  if (asUser) url.searchParams.set('as_user_id', asUser);
  const r = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
    },
    body: form ? new URLSearchParams(form) : undefined,
  });
  if (!r.ok) {
    const text = await r.text();
    const err = new Error(`Canvas ${method} ${url.pathname} -> ${r.status}: ${text.slice(0, 300)}`);
    err.status = r.status;
    throw err;
  }
  return { data: r.status === 204 ? null : await r.json(), next: nextLink(r.headers.get('link')) };
}

const nextLink = (h) => h?.split(',').find((p) => /rel="next"/.test(p))?.match(/<([^>]+)>/)?.[1] || null;

async function paginate(path) {
  const out = [];
  let next = path;
  while (next) {
    const { data, next: n } = await api(next);
    out.push(...data);
    next = n;
  }
  return out;
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) {
        const idx = i++;
        results[idx] = await fn(items[idx]).catch((e) => (console.warn(e.message), null));
      }
    }),
  );
  return results;
}

// Canvas only reports self-enrolment on the single-course endpoint, not in the account listing,
// so we list the account's courses and check each one. The result is cached.
const allowsSelfEnrol = (c) => c && (c.self_enrollment === true || !!c.self_enrollment_code);

function shape(c, detail) {
  return {
    id: c.id,
    name: c.name,
    code: c.course_code,
    description: detail?.public_description || c.public_description || '',
    image: c.image_download_url || null,
    term: c.term?.name && c.term.name !== 'Default Term' ? c.term.name : null,
    category: c.account_name || c.subaccount_name || null,
    teachers: (c.teachers || []).map((t) => t.display_name),
    startAt: c.start_at,
    endAt: c.end_at,
    url: `${baseUrl}/courses/${c.id}`,
  };
}

let cache = { at: 0, courses: null, pending: null };

async function loadSelfEnrolCourses() {
  const qs = new URLSearchParams([
    ['per_page', '100'],
    ['published', 'true'],
    ['state[]', 'available'],
    ['include[]', 'term'],
    ['include[]', 'teachers'],
    ['include[]', 'course_image'],
    ['include[]', 'account_name'],
    ['include[]', 'public_description'],
  ]);
  const courses = await paginate(`/api/v1/accounts/${accountId}/courses?${qs}`);
  const now = Date.now();
  const candidates = courses.filter((c) => !(config.hideConcluded && c.end_at && Date.parse(c.end_at) < now));

  const details = await mapLimit(candidates, 8, (c) =>
    api(`/api/v1/courses/${c.id}?include[]=self_enrollment_code&include[]=public_description`).then((r) => r.data),
  );
  return candidates
    .map((c, i) => (allowsSelfEnrol(details[i]) ? shape(c, details[i]) : null))
    .filter(Boolean)
    .sort((a, b) => a.name.localeCompare(b.name));
}

const live = {
  async listSelfEnrolCourses({ fresh = false } = {}) {
    const ttl = config.cacheMinutes * 60 * 1000;
    if (!fresh && cache.courses && Date.now() - cache.at < ttl) return cache.courses;
    cache.pending ||= loadSelfEnrolCourses()
      .then((courses) => (cache = { at: Date.now(), courses, pending: null }).courses)
      .catch((e) => {
        cache.pending = null;
        throw e;
      });
    return cache.pending;
  },

  async enrolledCourseIds(userId) {
    const qs = new URLSearchParams([
      ['per_page', '100'],
      ['state[]', 'active'],
      ['state[]', 'invited'],
      ['state[]', 'creation_pending'],
    ]);
    const enrolments = await paginate(`/api/v1/users/${userId}/enrollments?${qs}`);
    return new Set(enrolments.map((e) => e.course_id));
  },

  async enrol(userId, courseId) {
    // Re-check on the server right before enrolling. Never trust the cached list or the browser.
    const { data: course } = await api(`/api/v1/courses/${courseId}?include[]=self_enrollment_code`);
    if (!allowsSelfEnrol(course)) {
      const e = new Error('This course is not open for self-enrolment.');
      e.status = 403;
      throw e;
    }
    const { data: enrolment } = await api(`/api/v1/courses/${courseId}/enrollments`, {
      method: 'POST',
      form: {
        'enrollment[user_id]': userId,
        'enrollment[type]': 'StudentEnrollment',
        'enrollment[enrollment_state]': 'active',
        'enrollment[self_enrolled]': 'true', // marks it as self-enrolled, so the learner can drop the course
        'enrollment[notify]': String(config.notifyOnEnrol),
      },
    });
    if (config.addToFavourites) {
      // Puts the card on the Dashboard even if the learner has customised their favourites.
      await api(`/api/v1/users/self/favorites/courses/${courseId}`, { method: 'POST', asUser: userId }).catch((e) =>
        console.warn('[favourite] skipped:', e.message),
      );
    }
    return { enrolmentId: enrolment.id, courseUrl: `${baseUrl}/courses/${courseId}` };
  },
};

export const canvas = config.mock ? mockCanvas : live;
