import test from 'node:test';
import assert from 'node:assert/strict';
import { emailFormatError, passwordFormatError, signupFieldForAuthError, usernameFormatError, validateSignupFields } from '../src/lib/supabase/registration-validation.ts';

test('username format validation keeps the existing length and separator rules', () => {
  assert.equal(usernameFormatError('abc'), '');
  assert.equal(usernameFormatError('a'.repeat(20)), '');
  assert.match(usernameFormatError('ab'), /3–20/);
  assert.match(usernameFormatError('a'.repeat(21)), /3–20/);
  assert.match(usernameFormatError('foo__bar'), /single underscores/);
  assert.match(usernameFormatError('_foobar'), /single underscores/);
  assert.match(usernameFormatError('foo-bar'), /single underscores/);
});

test('signup form validation attaches email, password, mismatch, terms, and taken errors by field', () => {
  assert.equal(emailFormatError('person@example.test'), '');
  assert.match(emailFormatError('person@invalid'), /valid email/);
  assert.equal(passwordFormatError('Strong-pass1'), '');
  assert.match(passwordFormatError('short'), /required security rules|8\+/i);
  const errors = validateSignupFields({ username: 'valid_name', email: 'bad', password: 'Weak', confirm: 'Other', termsAccepted: false, usernameTaken: true });
  assert.match(errors.username, /already taken/);
  assert.match(errors.email, /valid email/);
  assert.match(errors.password, /uppercase/);
  assert.match(errors.confirm, /do not match/);
  assert.match(errors.terms, /accept/);
});

test('Supabase signup errors map by stable code before username conflict fallback', () => {
  assert.equal(signupFieldForAuthError('weak_password', 'invalid'), 'password');
  assert.equal(signupFieldForAuthError(undefined, 'Password does not meet the authentication requirements.'), 'password');
  assert.equal(signupFieldForAuthError('invalid_email', 'invalid'), 'email');
  assert.equal(signupFieldForAuthError('captcha_failed', 'rejected'), null);
  assert.equal(signupFieldForAuthError(undefined, 'That username is unavailable or invalid.'), 'username');
  assert.equal(signupFieldForAuthError('email_exists', 'User already registered'), null);
});
