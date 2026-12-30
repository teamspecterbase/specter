# Learning

Turn outcome feedback, correction-driven skills, and tool selection learning.

Learning is how the entity improves over time. Not through gradient descent — through structured experience feedback. Every turn is scored, corrections become skills, and tool reliability shapes future decisions.

Specter's learning systems close the feedback loop that connects *what happened* to *what to do differently*. Other subsystems ([distillation](memory.md#experience-distillation), [evolution](identity.md#trait-evolution), [narrative](memory.md#narrative-identity)) accumulate experience — the learning layer evaluates it and feeds it back into behavior.

## Turn outcome store

Every committed turn produces a **turn outcome** record: a structured quality signal capturing what the agent did, how it went, and how the user reacted.

### What gets recorded

| Field | Description |
|-------|-------------|
| **Route** | Whether the turn used `reflex` (fast) or `deliberate` (tool-using) cognition |
| **Faculty** | The internal mode selected: `social`, `research`, `planning`, `execution`, or `review` |
| **Tools used** | Which tools were called during the turn |
| **Tool success rate** | Fraction of tool calls that succeeded (0.0–1.0) |
| **User signal** | Classified reaction: `positive`, `neutral`, `corrective`, `repetition`, or `negative` |
| **Outcome score** | Composite quality score (0.0–1.0) blending all signals |
| **Input hash** | Fingerprint for deduplication |
| **Embedding** | Input embedding for future similarity-based strategy recall |

### User signal detection

The system classifies the user's next message as a reaction to the agent's previous turn. Detection is purely heuristic — no LLM call required:

  #### Positive
    Gratitude or satisfaction: "thanks," "perfect," "that's exactly what I needed," "nailed it." Detected by keyword match and pattern matching against common positive phrasings.
  
  #### Corrective
    The user is fixing a mistake: "no, I meant...," "that's wrong," "you misunderstood," "actually, I wanted..." Triggers [correction-driven learning](#correction-driven-learning).
  
  #### Repetition
    The user is re-asking a question the agent already answered (or failed to answer). Detected by Jaccard token overlap against the last five user messages (threshold 0.7).
  
  #### Negative
    Frustration or dissatisfaction: "useless," "that's garbage," "you're broken," "forget it."
  
  #### Neutral
    Default when none of the above patterns match — the most common classification.
  

### Outcome score

The composite score (0.0–1.0) blends three factors:

| Factor | Weight | Range |
|--------|--------|-------|
| **User signal** | Dominant | positive=0.90, neutral=0.55, corrective=0.20, repetition=0.15, negative=0.05 |
| **Tool success rate** | ±0.15 modifier | Based on tool_success_rate relative to 0.5 baseline |
| **Reply substantiveness** | ±0.10 modifier | Penalty for empty replies, small bonus for substantial content |

Over time, the running average of outcome scores provides a **quality metric** for the entity's performance. The `TurnOutcomeStore` exposes `average_outcome_score(window=50)` for downstream consumers.

### Query API

The outcome store supports several query patterns for downstream learning:

- **`query_similar(embedding, limit=5)`** — Find past turns with similar inputs by embedding cosine similarity. Enables strategy recall: "last time someone asked something like this, what worked?"
- **`recent_outcomes(limit=20)`** — Chronological recent history for trend analysis.
- **`tool_effectiveness(window=100)`** — Per-tool aggregate stats: uses, average outcome score, average success rate.

### Storage

Turn outcomes are stored in the `turn_outcomes` table, present in both SQLite and Postgres schemas. The table is included in `_EXPERIENCE_TABLES` so `wipe_experience_tables` clears it along with other lived-memory data.

## Correction-driven learning

When the user signal is `corrective`, the system automatically converts the correction into durable memory — ensuring the same mistake is not repeated.

### How it works

```
User: "no, I meant the config.yaml file in the root directory"
  ↓ classify_user_signal() → "corrective"
  ↓ extract_correction_content()
  ↓ Creates high-confidence belief (0.95, source="user_correction")
  ↓ Creates procedural skill ("correction-the-config-yaml-file-in")
```

Two artifacts are created:

  <div>
    ### Belief
    A high-confidence (0.95) belief with `category: "correction"` and `source: "user_correction"`. This ensures the corrected fact surfaces in future belief queries and distillation passes. If an embedding model is configured, the correction content is also embedded for semantic retrieval.
  </div>
  <div>
    ### Procedural skill
    A Markdown file titled `correction-<slug>` containing the original agent statement, the user's correction, and the rule. This skill surfaces via [procedural memory recall](memory.md#procedural-memory-skills) whenever a future conversation matches the correction keywords.
  </div>

The correction extractor attempts to isolate the *instructive* portion of the message (everything after the correction signal), falling back to the full message if extraction fails.

## Tool selection learning

The `SelfModelStore` converts accumulated tool usage and failure data into **system-prompt hints** that influence future tool selection.

### How hints are generated

After each turn, the self-model records tool usage and failures. The `tool_effectiveness_hints()` method analyzes this data:

| Condition | Hint type |
|-----------|-----------|
| Tool has ≥50% failure rate **and** ≥2 failures | ⚠ **Warning** — warns the model to consider alternatives |
| Tool has 0% failure rate **and** ≥5 uses | ✓ **Boost** — notes the tool as reliable |
| Fewer than 3 total uses | Ignored — not enough data for a reliable signal |

### Where hints appear

Tool hints are injected into the **turn context preamble** under a `[Tool experience notes]` section, alongside body state, procedural memory, and the self-model summary. Example:

```
[Tool experience notes]
Tool warnings (from experience):
⚠ search_web has failed 4/6 times recently (67%). Consider alternatives or verify preconditions.
Reliable tools: ✓ read_file (12 uses, 100% success); ✓ execute_python (8 uses, 100% success)
```

This influences tool selection *without* hard-blocking any tool — the model can still use a warned tool if context justifies it, but it enters the decision with awareness of past reliability.

## Integration with other subsystems

Learning systems are designed to work alongside existing memory and identity layers:

| Subsystem | Interaction |
|-----------|-------------|
| **Distillation** | Correction-driven learning runs _after_ distillation in the commit pipeline, using the same conversation context |
| **Evolution** | Outcome scores provide a potential fitness signal for trait evolution (P2 extension) |
| **Procedural memory** | Correction skills are stored in the same skill directory and recalled the same way as manually-created skills |
| **Beliefs** | Correction beliefs enter the same store as distillation-produced beliefs, with higher confidence (0.95 vs typical 0.7–0.8) |
| **Soma** | Turn outcomes are recorded after somatic appraisal, so the body state has already settled for the turn |

## Source files

| File | Role |
|------|------|
| `specter/memory/outcome_signals.py` | Pure signal detection: correction, repetition, positive/negative reaction, composite scoring |
| `specter/memory/turn_outcomes.py` | `TurnOutcomeStore`: record, query by similarity, tool effectiveness stats |
| `specter/memory/distillation.py` | `detect_and_persist_correction()` for correction-driven skill/belief creation |
| `specter/memory/self_model.py` | `tool_effectiveness_hints()` for system prompt injection |
| `specter/entity.py` | Integration: outcome recording in `_commit_turn()`, tool hints in context preamble |
