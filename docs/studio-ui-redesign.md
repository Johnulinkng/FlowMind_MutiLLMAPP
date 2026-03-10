# Studio UI Redesign

## Why

The previous Studio screen mixed three different jobs into the same visual level:

- chat composition
- response inspection
- analytics and governance

That caused two concrete problems:

1. The prompt box and the result area were split into separate panels, which breaks the main interaction loop.
2. Low-frequency telemetry and admin details were always visible, so the page felt noisy and unfocused.

## Design Direction

The redesign treats the product as a multi-LLM chat console first, and an analytics tool second.

Visual direction:

- warm editorial palette instead of generic AI neon
- strong center column for the conversation
- compact side rails for selection and inspection
- progressive disclosure for raw payloads and request summaries

## Information Architecture

### 1. Auth

- left: product framing and operating model
- right: a compact auth card

### 2. Workbench

- left rail: account, view switch, model switcher
- center: one continuous chat surface
- right rail: personal usage lens

### 3. Admin

- overview metrics first
- user list and user inspector side by side
- recent activity as a secondary stream, not the main screen

## Interaction Rules

- input and output stay in one panel
- conversation flows top to bottom
- raw payload stays behind disclosure
- model capability stays visible near the composer
- attachments stay inline with the composer, not in a detached upload block

## Components

- `selected-model-card`: keeps current model context visible
- `prompt-presets`: gives a few fast-start prompts without clutter
- `chat-surface`: transcript + composer as one unit
- `session-panel`: personal cost, token, and feature mix
- `activity cards`: short summaries instead of full prompt dumps
