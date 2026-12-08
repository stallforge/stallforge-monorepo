// Core setting for the active login provider. Written only by the login-provider admin routes
// and by the disable hook; not editable through the generic settings form.
export const LOGIN_PROVIDER_SETTING = Object.freeze({
  owner: 'core',
  key: 'auth.login_provider',
});

// Emails that always use the built-in password path while a provider is active (break-glass).
export const LOGIN_PROVIDER_LOCAL_ONLY_SETTING = Object.freeze({
  owner: 'core',
  key: 'auth.login_provider_local_only',
});

export const LOGIN_PROVIDER_SETTING_DECLARATION = Object.freeze({
  key: LOGIN_PROVIDER_SETTING.key,
  type: 'string',
  label: 'Active login provider',
  default: '',
  scope: 'platform',
  form: false,
  managed_by: 'security',
});

export const LOGIN_PROVIDER_LOCAL_ONLY_DECLARATION = Object.freeze({
  key: LOGIN_PROVIDER_LOCAL_ONLY_SETTING.key,
  type: 'json',
  label: 'Local-only sign-in emails',
  default: [],
  scope: 'platform',
  form: false,
  managed_by: 'security',
});
