---
starter_id: expo
package_manager: npm
project_name: kairos
hints:
  language_family: js
  team_size: solo
  deployment_target: cloudflare-workers
  ci_provider: github-actions
  ci_default_flow: auto-deploy-on-merge
  bootstrapper_confidence: verified
  path_taken: custom
  quality_override: false
  self_check_answers:
    typed: false
    from_official_starter: false
    conventions: false
    docs_current: false
    can_judge_agent: false
  has_auth: true
  has_payments: false
  has_realtime: true
  has_ai: true
  has_background_jobs: true
---

## Why this stack

A solo owner building an iPhone-first personal task manager with a web version, in TypeScript, wanting mainstream choices: Expo (React Native) gives one typed, convention-based codebase for iPhone and web, passes all four agent-friendly gates with verified scaffolding, and matches the owner's existing Cal Tracker project (Expo + Supabase + Claude via a backend function), so the stack is already familiar. The PRD's login, AI, background jobs and live cross-device updates are not in Expo itself, so Supabase is the managed backend for database, auth, file storage, realtime, scheduled jobs and the backend functions that hold AI keys. Delivery deviates from Expo's App Store default because the PRD rules out public release and free native installs expire weekly without server notifications: Kairos ships first as a Home Screen web app on Cloudflare Workers static assets (see infrastructure.md), with a native build added later for widgets and the share menu. Time-critical jobs run on Supabase's scheduler because GitHub Actions cron can be delayed; the owner's Raspberry Pi runs long agent work. The self-check was left unanswered twice and is recorded as all false; no nudge applied since Expo is the recommended default.
