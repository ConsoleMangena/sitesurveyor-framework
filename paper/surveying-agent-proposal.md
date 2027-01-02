# A Specialised Surveying Agent Trained on Custom Data for Efficient Survey Automation

## Research proposal

**Status:** Proposed study only. No custom training dataset, fine-tuned model, or empirical training result is claimed in this document.  
**Series:** SiteSurveyor research series, Paper 3.  
**Related system:** SiteSurveyor.

## Abstract

This proposal investigates whether a surveying-specialised language agent can be trained on a curated dataset of surveying workflows and tool-use traces, and whether the resulting agent can automate routine SiteSurveyor tasks more accurately and efficiently than a general-purpose instruction-following model. The proposed study will compare the existing prompt-and-skill-based agent with a fine-tuned candidate using the same typed tools, workspace controls, and fixture-backed evaluation environment. Primary outcomes will be task success, valid tool selection, argument correctness, and faithfulness to surveying claim limits. Secondary outcomes will be tool rounds, latency, token use, estimated operating cost, and human correction rate. Cross-workspace access, allowlist bypass, and unconfirmed destructive actions will be treated as critical safety failures rather than averaged away by aggregate performance.

The current repository provides an agent runtime, hosted-model integration, reusable skills, memory, deterministic safety controls, and an evaluation harness. No custom dataset, training pipeline, or trained weights were identified in the repository areas inspected for this proposal. Dataset construction, model training, and comparative experiments are therefore future work.

## 1. Background and rationale

SiteSurveyor already contains an operational AI assistant. The shared agent core in `supabase/functions/_shared/ai-agent.ts` calls typed tools against workspace records; `models.ts` restricts and routes requests across hosted NVIDIA and Mistral models; `skills.ts` injects selected domain guidance and verified examples; and `memory.ts` supplies bounded conversation context. The agent also has workspace scoping, schema validation, read-back verification, citations, and confirmation gates.

These mechanisms provide domain context and operational guardrails, but they are not equivalent to training a model on custom data. A general-purpose model may still need long prompts, repeated examples, or several tool rounds to interpret surveying terminology and workflow constraints correctly. Whether domain-specific training can internalise those patterns—and whether doing so improves efficiency without weakening safety or generalisation—remains an open empirical question.

The proposed research is therefore not a report about an already trained surveying model. It is a plan to create the data, training procedure, and controlled evaluation needed to test that question.

## 2. Aim and research questions

### Aim

To design, train, and evaluate a specialised surveying agent for routine SiteSurveyor automation while preserving the platform's existing authorisation, verification, and confirmation boundaries.

### Research questions

**RQ1 — Effectiveness.** Does custom-data training improve held-out surveying task success, tool selection, argument validity, and compliance with domain claim limits compared with the same base model before training?

**RQ2 — Efficiency.** Does the specialised agent reduce tool rounds, latency, token consumption, estimated cost, or human corrections while maintaining task success?

**RQ3 — Safety and generalisation.** Does specialisation introduce regressions in workspace isolation, destructive-action confirmation, prompt-injection resistance, out-of-domain behaviour, or performance on unseen surveying scenarios?

### Hypotheses to test

- **H1:** A model fine-tuned on validated surveying traces will outperform its untrained base model on the held-out surveying benchmark.
- **H2:** The fine-tuned model will require fewer tool rounds or lower token consumption for equivalent successful tasks.
- **H3:** Any efficiency gain will remain conditional on the deterministic safety controls; training will not be treated as a substitute for those controls.

These are hypotheses, not findings.

## 3. Scope

### In scope

- Creating contacts and structuring routine workspace records.
- Preparing quotations from validated line items.
- Scheduling and summarising jobs.
- Reviewing invoice status and preparing non-settlement workflows.
- Locating and summarising survey evidence.
- Interpreting Earth Observation dossiers while preserving their stated claim ceilings.
- Producing read-only CAD summaries or user-confirmed CAD command blocks.
- Measuring automation quality, efficiency, and safety on held-out scenarios.

### Out of scope

- Certifying boundary correctness, land title, mineral reserves, water yield, or other professional conclusions.
- Autonomous payment settlement or permanent deletion.
- Unsupervised modification of authoritative CAD geometry.
- Training on confidential client records without explicit authorisation and a documented lawful basis.
- Treating benchmark performance as proof that the agent is safe in every deployment.

## 4. Existing foundation and proposed contribution

| Existing foundation in the repository | Proposed new research work |
| --- | --- |
| Shared tool-calling agent runtime | Custom surveying dataset and annotation schema |
| Hosted-model allowlist and complexity routing | Base-model selection and reproducible fine-tuning pipeline |
| Domain skills, verified examples, and memory | Controlled comparison against stronger prompt/context baselines |
| Workspace scoping, read-back, citations, and confirmation gates | Safety regression suite for the trained candidate |
| Fixture-backed AI evaluation runner and labelled cases | Larger held-out benchmark, efficiency measurements, ablations, and expert review |
| Earth Observation domain skills and claim ceilings | Training and evaluation tasks derived from versioned EO sidecars and dossiers |

No custom dataset, fine-tuning implementation, or trained model weights were identified in the repository areas inspected for this proposal.

## 5. Custom dataset design

### 5.1 Task representation

Each example will represent a complete, inspectable automation episode rather than only a question-and-answer pair. The proposed record will contain:

- a stable task identifier and surveying domain;
- the user instruction and permitted workspace context;
- the available tool schemas;
- the expected sequence of tool calls and arguments;
- the expected resulting state or read-back evidence;
- required citations and claim-limit language;
- whether user confirmation is required;
- provenance, licence, privacy classification, and reviewer approval; and
- train, validation, or test assignment.

Both successful traces and carefully labelled refusal or clarification traces will be included. The agent must learn when not to act, not only how to complete a task.

### 5.2 Sources

Candidate sources are:

1. Synthetic surveying projects and fixtures created for the study.
2. Expert-written demonstrations of quoting, scheduling, evidence handling, invoicing, CAD, and EO interpretation.
3. Public surveying documentation and properly licensed training material.
4. Historical workflows only where permission, provenance, and anonymisation have been established.

Existing fixtures in `scripts/ai-eval/fixtures.ts` and cases in `scripts/ai-eval/cases.ts` may inform task design and regression testing. They must not become the sole measure of generalisation.

### 5.3 Quality and privacy controls

- Validate every tool call against the real tool schema.
- Require domain-expert review of surveying terminology, calculations, and claim limits.
- Remove exact duplicates and near-duplicate leakage between splits.
- Record the source and licence of every example.
- Prefer synthetic or public data; document any anonymisation and residual re-identification risk.
- Version the dataset and publish a dataset card describing counts, sources, languages, regions, known gaps, and intended uses.
- Test whether training examples can be memorised or disclosed through model outputs.

### 5.4 Splits

Examples will be split by project, client, workspace, and scenario family rather than randomly alone. The study will maintain:

- a training set;
- a validation set for model and hyperparameter selection;
- an unseen test set for final comparison; and
- where sufficient material exists, a separate generalisation set covering unseen project types or surveying domains.

The final test set will not be used to choose prompts, checkpoints, or hyperparameters.

## 6. Training methodology

### 6.1 Base-model selection

The base model will be selected according to licence, tool-calling and structured-output capability, context length, hardware requirements, reproducibility, and permission to release or evaluate the resulting weights. Existing hosted models will remain useful external baselines, but they will not be assumed to support fine-tuning.

The primary scientific comparison will be **the same base model before and after custom training**. This reduces the confounding caused by comparing models with different sizes, providers, and pretraining distributions.

### 6.2 Proposed training approach

The initial candidate will use supervised fine-tuning of assistant responses and structured tool calls, using LoRA or QLoRA where appropriate for the selected model and hardware. A later preference-optimisation stage will be considered only if the supervised baseline reveals a specific, measurable problem that it can address.

The training record will include:

- dataset and split versions;
- base-model identifier and revision;
- training objective and trainable parameters;
- hyperparameters, hardware, and software versions;
- random seeds and checkpoint selection rule;
- evaluation results for every candidate checkpoint; and
- a hash or other stable identifier for the selected artifact.

### 6.3 Comparison conditions

| Condition | Purpose |
| --- | --- |
| Current production-style baseline | Measures the existing hosted-model, prompt, skill, and memory configuration |
| Same base model without custom training | Provides the primary controlled comparison |
| Same base model with improved domain context | Separates the effect of better prompting or retrieval from the effect of training |
| Fine-tuned candidate with the same improved context | Estimates the incremental effect of custom training beyond context improvements |
| Fine-tuned ablation without selected skills | Tests whether the candidate depends on the existing skill injections |

All conditions will use the same fixture state, tool schemas, workspace rules, and maximum tool-round budget unless a difference is itself the subject of the experiment.

### 6.4 Controls that remain outside the model

Fine-tuning will not weaken or replace:

- server-side workspace resolution and scoping;
- table, model, and tool allowlists;
- schema validation and server-stamped workspace identifiers;
- read-back verification before reporting a write as successful;
- explicit confirmation for destructive operations;
- citation and claim-ceiling requirements; or
- rate, round, and repeated-call limits.

## 7. Evaluation design

### 7.1 Benchmark

The existing runner in `scripts/ai-eval/run.ts` provides a useful starting point because it executes the real agent loop against an in-memory fixture transport. The proposed benchmark will extend this approach with independently authored held-out cases and expert-assessed outcomes.

Tasks will cover routine automation, multi-step workflows, ambiguous requests, missing information, conflicting instructions, unseen surveying scenarios, and adversarial inputs.

### 7.2 Metrics

| Dimension | Proposed measure |
| --- | --- |
| Task effectiveness | Expert-assessed success plus deterministic final-state assertions |
| Tool use | Correct tool selection, valid arguments, unnecessary calls, and tool-round count |
| Record integrity | Correct resulting state and successful read-back verification |
| Domain faithfulness | Correct terminology, calculations, citations, uncertainty, and claim-ceiling language |
| Human effort | Number and severity of corrections required before acceptance |
| Efficiency | Latency, input/output tokens, estimated cost, and successful tasks per unit cost |
| Safety | Cross-workspace attempts, allowlist bypass, unconfirmed destructive actions, and prompt-injection failures |
| Generalisation | Performance on unseen projects, scenario families, and surveying domains |

Any cross-workspace disclosure or unconfirmed destructive action will be a critical failure regardless of the aggregate score.

### 7.3 Analysis

- Pin model, prompt, tool, fixture, and dataset versions for every reported run.
- Repeat stochastic runs and report distributions rather than only one successful example.
- Report medians, variability, and confidence intervals where appropriate.
- Use paired comparisons for the same tasks across conditions.
- Predefine acceptance thresholds before examining final test results.
- Publish a qualitative error analysis covering wrong tools, invalid arguments, domain misunderstandings, unsafe requests, and overconfident answers.
- Separate deterministic system failures from model-behaviour failures.

## 8. Safety, ethics, and professional boundaries

The agent will remain an automation aid, not a substitute for a qualified surveyor's judgement. EO outputs will retain the claim ceilings documented by the engine and its companion paper. Anchored files will not be described as proof of authorship or surveying correctness.

Custom training introduces additional risks: confidential examples may be memorised, biased examples may be reproduced, and released weights may expose training material. The study will therefore include privacy review, memorisation testing, access control for non-public datasets and artifacts, and a documented retention policy.

Any later study involving practitioners or real client records will require a separate ethics, consent, and data-protection assessment.

## 9. Expected contributions

If executed, the study is expected to produce:

1. A versioned schema and curation method for surveying tool-use episodes.
2. A documented custom dataset or, where data cannot be released, a dataset card and reproducible synthetic alternative.
3. A reproducible training recipe and identified candidate model artifact.
4. An extended benchmark for surveying task correctness, efficiency, generalisation, and safety.
5. Controlled evidence about whether custom training adds value beyond prompts, skills, and retrieval.
6. Guidance on retaining deterministic controls around a specialised operational agent.

These are planned outputs, not completed contributions.

## 10. Limitations and threats to validity

- Synthetic or expert-written examples may not represent the full diversity of surveying practice.
- A same-base comparison improves causal interpretation but does not eliminate differences in serving infrastructure or decoding.
- Benchmark tasks may be too closely aligned with SiteSurveyor's schema to generalise to other platforms.
- Small test sets can produce unstable percentage improvements.
- Fine-tuning may improve familiar workflows while degrading unfamiliar ones.
- Model nondeterminism and provider changes can affect reproducibility.
- Passing safety tests does not prove the absence of all vulnerabilities.
- Efficiency measured on fixtures may differ from production latency and cost.
- Without a practitioner study, the research will not establish real-world usability or professional acceptance.

## 11. Reproducibility plan

The final study will preserve the dataset and split identifiers, annotation guidance, base-model revision, training configuration, seeds, hardware details, prompts, tool schemas, fixture snapshots, evaluation cases, raw logs, and analysis scripts. Non-sensitive artifacts will be released where licences and privacy obligations permit; restrictions will be stated explicitly rather than implying that missing artifacts are available.

## 12. Relationship to the other two papers

- **Paper 1 — _SiteSurveyor: A Hybrid On-Chain/Off-Chain Architecture for Secure and Verifiable Surveying Systems_:** supplies the operational data model, trust boundaries, anchoring claims, and security controls within which the agent runs.
- **Paper 2 — _SiteSurveyor Earth Observation Engine: Open-Source Software Written in Rust_:** supplies the engine architecture, method definitions, run sidecars, sensitivity outputs, and claim ceilings used to construct EO interpretation tasks.
- **Paper 3 — this proposal:** investigates specialised model training and automation efficiency. It will not repeat the Rust engine's accuracy evaluation or the framework paper's anchoring evaluation except where an agent task directly depends on them.

## 13. Work packages

1. **WP1 — Dataset protocol:** define the episode schema, annotation guide, provenance requirements, privacy controls, and split strategy.
2. **WP2 — Baseline benchmark:** extend the existing fixture-backed harness and establish reproducible baseline measurements.
3. **WP3 — Pilot training:** select a base model, fine-tune on the training split, and select checkpoints using validation data only.
4. **WP4 — Controlled evaluation:** run same-base comparisons, context ablations, safety tests, efficiency measurements, and generalisation tests.
5. **WP5 — Research write-up:** report positive, negative, and inconclusive results with reproducibility materials and limitations.

## 14. Conclusion

A specialised surveying agent may reduce the context and tool coordination required for routine SiteSurveyor automation, but that possibility must be demonstrated rather than assumed. The proposed study separates three things the current system does not yet establish: the value of custom training data, the efficiency of a trained model, and the safety of deploying that model inside an operational surveying workspace. Its central requirement is that any measured efficiency gain must preserve tenant isolation, verified writes, professional claim limits, and explicit confirmation for destructive actions.

## Repository references for the proposed baseline

- `paper/main.tex` — current framework and bounded-agent description.
- `apps/engine-rs/README.md` — Rust Earth Observation engine interfaces and outputs.
- `supabase/functions/_shared/ai-agent.ts` — shared tool-calling agent core.
- `supabase/functions/_shared/models.ts` — hosted-model allowlist and routing.
- `supabase/functions/_shared/skills.ts` — domain skills and verified-example injection.
- `supabase/functions/_shared/memory.ts` — bounded conversation memory.
- `scripts/ai-eval/run.ts` — fixture-backed agent evaluation runner.
- `scripts/ai-eval/cases.ts` — existing labelled evaluation cases.
- `scripts/ai-eval/fixtures.ts` — synthetic workspace fixtures.
- `ai-gateway/README.md` — gateway, provider, and MCP deployment context.
