// In-memory stand-in for Canvas, so the catalogue can be demoed without a Canvas instance.
const base = 'https://canvas.example.com';
const c = (id, name, code, category, term, teachers, description, selfEnrol = true) => ({
  id, name, code, category, term, teachers, description, selfEnrol,
  image: null, startAt: null, endAt: null, url: `${base}/courses/${id}`,
});

const courses = [
  c(101, 'Foundations of Leadership', 'LEAD101', 'Leadership', '2027 Intake', ['Dr. N. Mokoena'], 'Core leadership principles, self-awareness and leading small teams.'),
  c(102, 'Biblical Worldview Essentials', 'BWE100', 'Theology', '2027 Intake', ['Ps. J. van der Merwe'], 'A guided introduction to reading Scripture and forming a coherent worldview.'),
  c(103, 'Digital Marketing Basics', 'DM110', 'Business', 'Self-paced', ['A. Pillay'], 'Social media, email and search: plan and run your first campaign.'),
  c(104, 'Financial Literacy for Ministry', 'FIN120', 'Business', 'Self-paced', ['R. Daniels', 'L. Botha'], 'Budgeting, stewardship and simple reporting for churches and NPOs.'),
  c(105, 'Public Speaking & Preaching', 'COM210', 'Communication', '2027 Intake', ['Ps. S. Ndlovu'], 'Structure, delivery and confidence. Includes recorded practice sessions.'),
  c(106, 'Introduction to Counselling', 'CNS101', 'Pastoral Care', 'Self-paced', ['Dr. M. Khumalo'], 'Listening skills, boundaries and when to refer.'),
  c(107, 'Project Management Fundamentals', 'PM100', 'Business', '2027 Intake', ['T. Jacobs'], 'Scope, schedule, risk and the tools to keep projects moving.'),
  c(108, 'Staff Onboarding (Restricted)', 'HR001', 'Internal', null, ['HR Team'], 'Not self-enrolable; should never appear.', false),
];

// A few courses get a (generated) course image so the image path is exercised in the demo.
const withImage = new Set([101, 102, 105]);
for (const x of courses) if (withImage.has(x.id)) x.image = `/api/courses/${x.id}/image`;
const mockImage = (id) => {
  const hue = (id * 47) % 360;
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 60% 45%)"/><stop offset="1" stop-color="hsl(${(hue + 60) % 360} 55% 30%)"/></linearGradient></defs>
<rect width="400" height="200" fill="url(#g)"/><circle cx="330" cy="40" r="70" fill="#fff" opacity=".12"/><circle cx="60" cy="190" r="90" fill="#fff" opacity=".08"/></svg>`);
};

const enrolments = new Map(); // userId -> Set(courseId)
enrolments.set('1001', new Set([103]));

export const mockCanvas = {
  async listSelfEnrolCourses() {
    return courses.filter((x) => x.selfEnrol).map(({ selfEnrol, ...rest }) => rest);
  },
  async courseImage(courseId) {
    const course = courses.find((x) => x.id === courseId);
    if (!course?.selfEnrol || !withImage.has(courseId)) return null;
    return { type: 'image/svg+xml', buf: mockImage(courseId) };
  },
  async enrolledCourseIds(userId) {
    return new Set(enrolments.get(userId) || []);
  },
  async enrol(userId, courseId) {
    const course = courses.find((x) => x.id === courseId);
    if (!course || !course.selfEnrol) {
      const e = new Error('This course is not open for self-enrolment.');
      e.status = 403;
      throw e;
    }
    if (!enrolments.has(userId)) enrolments.set(userId, new Set());
    enrolments.get(userId).add(courseId);
    await new Promise((r) => setTimeout(r, 400));
    return { enrolmentId: Date.now(), courseUrl: course.url };
  },
};
