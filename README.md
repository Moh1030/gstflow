# GSTFlow

GST data preparation and reconciliation platform for Indian e-commerce sellers (Phase 1 MVP in progress).

> **Disclaimer:** GSTFlow is a data preparation and reconciliation tool only. It does **not** perform automatic GST portal filing, connect to GSTN APIs, or store GST portal passwords/OTPs.

## Current Progress
- **Step 1 & 2:** Architecture, folder structure, common transaction model, and DB schema approved.
- **Step 3 (Done):** Standalone pure-JS `gst-engine` built and unit-tested (`23/23` tests passing).

## Running Tests
```bash
npm test
```

## Documentation
- [Architecture](docs/architecture.md)
- [GST Rules & CA Verification Checklist](docs/gst-rules.md)
