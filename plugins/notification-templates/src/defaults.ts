export const SEED_VERSION = '1';

export const DEFAULT_TEMPLATES = [
  {
    event_name: 'order.placed',
    subject: 'Your order {{order_number}} is confirmed',
    body_html: '<p>Thank you for your order <strong>{{order_number}}</strong>. Total: {{total_display}}.</p>',
    body_text: 'Thank you for your order {{order_number}}. Total: {{total_display}}.',
  },
  {
    event_name: 'order.shipped',
    subject: 'Your order {{order_number}} has shipped',
    body_html:
      '<p>Your order <strong>{{order_number}}</strong> is on its way. Carrier: {{carrier}}. Tracking: {{tracking_number}}.</p>',
    body_text: 'Your order {{order_number}} is on its way. Carrier: {{carrier}}. Tracking: {{tracking_number}}.',
  },
  {
    event_name: 'customer.registered',
    subject: 'Welcome to {{store_name}}',
    body_html: '<p>Welcome, {{first_name}}. Your account is ready.</p>',
    body_text: 'Welcome, {{first_name}}. Your account is ready.',
  },
  {
    event_name: 'customer.email_verification_requested',
    subject: 'Verify your email address',
    body_html: '<p>Verify your email by opening <a href="{{verify_url}}">this link</a>.</p>',
    body_text: 'Verify your email by opening {{verify_url}}',
  },
  {
    event_name: 'customer.password_reset_requested',
    subject: 'Reset your password',
    body_html:
      '<p>Reset your password with <a href="{{reset_url}}">this link</a>. It expires in {{ttl_minutes}} minutes.</p>',
    body_text: 'Reset your password with {{reset_url}} . It expires in {{ttl_minutes}} minutes.',
  },
] as const;

export const SAMPLE_VARS: Record<string, Record<string, string>> = {
  'order.placed': {
    order_number: '1001',
    order_id: 'order-sample',
    total_display: '19.99 USD',
    currency: 'USD',
    store_name: 'Sample Store',
  },
  'order.shipped': {
    order_number: '1001',
    order_id: 'order-sample',
    carrier: 'Example Carrier',
    tracking_number: 'TRACK123',
    tracking_url: 'https://example.test/track/TRACK123',
    store_name: 'Sample Store',
  },
  'customer.registered': {
    first_name: 'Ada',
    store_name: 'Sample Store',
  },
  'customer.email_verification_requested': {
    verify_url: 'https://example.test/verify/token',
    store_name: 'Sample Store',
  },
  'customer.password_reset_requested': {
    reset_url: 'https://example.test/reset/token',
    ttl_minutes: '30',
    store_name: 'Sample Store',
  },
};
