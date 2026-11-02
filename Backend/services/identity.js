// Who may have an account: MUBAS email addresses only, and students need a valid MUBAS registration number.
// Registration numbers look like BIS/23/ME/019: programme code / year of intake / department / number.

const EMAIL_DOMAIN = 'mubas.ac.mw';
const REG_PATTERN = /^([A-Z]{2,5})\/(\d{2})\/([A-Z]{2,3})\/(\d{3})$/;
const EMAIL_PATTERN = /^[a-z0-9][a-z0-9._-]*@mubas\.ac\.mw$/;
// Student addresses such as bis23-kchirwa@mubas.ac.mw start with the programme and year of the registration number.
const STUDENT_EMAIL_PREFIX = /^([a-z]{2,5})(\d{2})-/;

const fail = (message) => Object.assign(new Error(message), { status: 400 });

// Accepts small typing differences (lower case, dashes or spaces) and returns the standard form: BIS/23/ME/019.
function normaliseRegNumber(value) {
  return String(value || '').trim().toUpperCase().replace(/[\s\\-]+/g, '/').replace(/\/+/g, '/');
}

function checkEmail(value) {
  const email = String(value || '').trim().toLowerCase();
  if (!EMAIL_PATTERN.test(email)) throw fail(`Use your MUBAS email address (ending in @${EMAIL_DOMAIN}).`);
  return email;
}

function checkRegNumber(value, now = new Date()) {
  const reg = normaliseRegNumber(value);
  const match = REG_PATTERN.exec(reg);
  if (!match) throw fail('Enter your registration number as it appears on your student ID, for example BIS/23/ME/019.');
  // Year of intake: from the last 10 years, never in the future.
  const year = Number(match[2]);
  const thisYear = now.getFullYear() % 100;
  if (year > thisYear || year < thisYear - 10) throw fail(`The year in ${reg} (20${match[2]}) is not a valid intake year.`);
  if (Number(match[4]) === 0) throw fail(`${reg} is not a valid registration number.`);
  return reg;
}

// A student's email and registration number must belong together when the email carries a programme and year.
function checkStudentIdentity({ email, studentId }) {
  const cleanEmail = checkEmail(email);
  const reg = checkRegNumber(studentId);
  const prefix = STUDENT_EMAIL_PREFIX.exec(cleanEmail);
  const [programme, year] = reg.split('/');
  if (prefix && (prefix[1].toUpperCase() !== programme || prefix[2] !== year)) throw fail(`Your email (${cleanEmail}) is for ${prefix[1].toUpperCase()} 20${prefix[2]}, but the registration number ${reg} is for ${programme} 20${year}. Check both.`);
  return { email: cleanEmail, studentId: reg };
}

function checkFullName(value) {
  const name = String(value || '').trim().replace(/\s+/g, ' ');
  if (name.length > 100 || !/^[A-Za-z][A-Za-z'.-]*( [A-Za-z][A-Za-z'.-]*)+$/.test(name)) throw fail('Enter your first name and surname (letters only).');
  return name;
}

module.exports = { EMAIL_DOMAIN, checkEmail, checkFullName, checkRegNumber, checkStudentIdentity, normaliseRegNumber };
