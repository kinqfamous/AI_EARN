export type SignupField = 'username' | 'email' | 'password' | 'confirm' | 'terms';
export type SignupFieldErrors = Partial<Record<SignupField, string>>;

export function usernameFormatError(value: string) {
  if (value.length < 3 || value.length > 20) return 'Username must contain 3–20 characters.';
  if (!/^[a-zA-Z0-9]+(?:_[a-zA-Z0-9]+)*$/.test(value)) return 'Use letters, numbers, or single underscores between characters.';
  return '';
}

export function emailFormatError(value: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()) ? '' : 'Enter a valid email address.';
}

export function passwordFormatError(value: string) {
  return value.length >= 8 && /[A-Z]/.test(value) && /[a-z]/.test(value) && /[0-9]/.test(value)
    ? ''
    : 'Use 8+ characters with uppercase, lowercase, and a number.';
}

export function signupFieldForAuthError(code: string | undefined, message: string): SignupField | null {
  const normalizedCode = (code || '').toLowerCase();
  const normalizedMessage = message.toLowerCase();
  if (normalizedCode === 'captcha_failed' || /captcha|security check/.test(normalizedMessage)) return null;
  if (['weak_password', 'password_too_short', 'password_too_weak'].includes(normalizedCode) || /password (does not meet|is too|must)/.test(normalizedMessage)) return 'password';
  if (['invalid_email', 'email_address_invalid'].includes(normalizedCode) || /enter a valid email/.test(normalizedMessage)) return 'email';
  // Username conflict is emitted by the existing profile uniqueness trigger.
  if (normalizedCode.includes('username') || /username/.test(normalizedMessage)) return 'username';
  return null;
}

export function validateSignupFields(input: { username: string; email: string; password: string; confirm: string; termsAccepted: boolean; usernameTaken?: boolean }): SignupFieldErrors {
  return {
    username: usernameFormatError(input.username) || (input.usernameTaken ? 'This username is already taken. Try another.' : ''),
    email: emailFormatError(input.email),
    password: passwordFormatError(input.password),
    confirm: input.password === input.confirm ? '' : 'Passwords do not match.',
    terms: input.termsAccepted ? '' : 'Please accept the Terms & Conditions to create an account.',
  };
}
