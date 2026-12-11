# APHAN — Site Visit Copilot

APHAN helps energy consultants turn site-visit photos, videos and conversations into a Reonic checklist. It links proposed answers to evidence, flags contradictions and shows what still needs human review before the team leaves the site.

Built by Yang and Sascha for the Reonic track at Big Berlin Hack 2026.

**[Try the public demo](https://aphan-reonic.onrender.com)** · **[Watch the two-minute walkthrough](https://youtu.be/_U6mYYKr9IU)** · **[Read the technical guide](docs/PROJECT-GUIDE.md)**

The public demo uses labeled synthetic examples and may take a moment to start. No account or API keys are needed to view it.

## What it does

- **Capture:** Collect photos, walkthrough videos and notes. Local quality checks flag problems such as blur and poor lighting.
- **Review:** Trace proposed checklist answers to a photo region or transcript quote. Unsupported answers stay open for review.
- **Follow up:** See conflicting evidence, missing items and estimated installation risks in one place.

![APHAN review screen showing conflicting evidence from a synthetic site visit](docs/screenshots/tc04-conflict-side-by-side.png)

## Run locally

Requires Node.js 24+.

```sh
npm ci
npm start
```

The app runs in demo mode without provider credentials. For live integrations, start with [`.env.example`](.env.example) and follow the [deployment guide](docs/DEPLOY.md). Keep real credentials out of Git.

## Project links

- [Technical guide: architecture, evaluation and API](docs/PROJECT-GUIDE.md)
- [Synthetic test cases](data/test-cases/README.md)
- [License](LICENSE)
