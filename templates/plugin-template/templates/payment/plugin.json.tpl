{
  "manifest_version": 0,
  "name": "__PLUGIN_NAME__",
  "version": "0.1.0",
  "license": "__LICENSE__",
  "type": "payment",
  "sdk": "__SDK_RANGE__",
  "entry": "src/index.ts",
  "capabilities": [
    "data:own",
    "events:emit",
    "crypto:use"
  ],
  "slots": [
    {
      "slot": "payment",
      "mode": "multi"
    }
  ],
  "settings": [
    {
      "key": "webhook_secret",
      "type": "secret",
      "label": "Webhook secret",
      "required": true
    }
  ],
  "tables": [
    {
      "name": "sessions",
      "columns": [
        {
          "name": "session_id",
          "type": "text"
        },
        {
          "name": "order_id",
          "type": "text"
        },
        {
          "name": "status",
          "type": "text"
        },
        {
          "name": "amount",
          "type": "money"
        },
        {
          "name": "currency",
          "type": "text"
        },
        {
          "name": "capture_method",
          "type": "text"
        },
        {
          "name": "captured",
          "type": "money"
        }
      ],
      "unique": [
        [
          "session_id"
        ],
        [
          "order_id"
        ]
      ],
      "indexes": [
        {
          "columns": [
            "order_id"
          ]
        }
      ]
    },
    {
      "name": "refunds",
      "columns": [
        {
          "name": "refund_key",
          "type": "text"
        },
        {
          "name": "session_id",
          "type": "text"
        },
        {
          "name": "amount",
          "type": "money"
        },
        {
          "name": "status",
          "type": "text"
        }
      ],
      "unique": [
        [
          "refund_key"
        ]
      ],
      "indexes": [
        {
          "columns": [
            "session_id"
          ]
        }
      ]
    },
    {
      "name": "events",
      "columns": [
        {
          "name": "event_id",
          "type": "text"
        }
      ],
      "unique": [
        [
          "event_id"
        ]
      ]
    }
  ],
  "events": {
    "emits": [
      "payment.status_changed"
    ]
  },
  "webhooks": [
    {
      "name": "provider",
      "handler": "handleWebhook"
    }
  ]
}
