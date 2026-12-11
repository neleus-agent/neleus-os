# neleus-os

**Let's Build.**

neleus-os is a local governance, risk and compliance vault with a team of AI agents that work inside it.
Every record has a human owner, every agent works only where it has been granted, and refusals are
recorded on hash-chained audit trails kept on your machine. [SECURITY.md](SECURITY.md) says how each trail
is checked and what a check cannot show. When a regulator or an auditor asks how your risks are
controlled, you show them the record.

## What it does when an agent oversteps

An agent in Neleus can only do what both it and its human may do. Ask an agent to write outside the floors
it holds and the write is refused, and the refusal is recorded on the audit chain. You can read back who
asked, which agent acted, and why it was stopped. The refusal does not depend on the record: if an audit
entry cannot be written (for example, the disk or the database is unavailable), the action is still refused,
but that refusal is missing from the trail. One kind of refusal is not recorded at all: the agent runtime
has built-in tools that Neleus does not offer, and when an agent calls one of them the call is refused and
no entry is written.

## What you get

- A vault for governance, risk and compliance: risks, controls, policies, assets, findings, audits,
  indicators, consent records and evidence, each record with a human owner.
- Every data domain, free: the GRC floor and a Personal floor, installed empty for your own records.
- 11 agents, each with a written role, working under two-lock authorization and maker-checker review.
- Your database on your machine. By default it binds to 127.0.0.1, and every secret is generated at
  install time.
- Your choice of model. Run an open-weights model on your own machine (Ollama, llama.cpp, vLLM, LM Studio),
  or add an API key for a hosted provider, in the EU or elsewhere. Nothing is preselected. Prompts and the
  records an agent reads go to the model you choose. Settings > Brain shows where each provider is based,
  and an EU-only mode is available there, off by default.

## Install

Windows and Linux. See [INSTALL.md](INSTALL.md). In short:

```
git clone https://github.com/neleus-agent/neleus-os.git
cd neleus-os
npm run setup -- --owner-email you@example.com
npm run dev
```

The first setup builds the agent runtime and takes 10 to 15 minutes.

## Status

neleus-os is a developer preview (0.x). Expect changes between releases. Report security issues privately,
as described in [SECURITY.md](SECURITY.md).

## Help and services

Modules and add-ons that automate work on top of the vault, and help with an implementation, are offered
separately. See [neleus.eu](https://neleus.eu).

## Licence

neleus-os is free to use and source-available. It is licensed under the PolyForm
Internal Use License 1.0.0 ([LICENSE.md](LICENSE.md)), unmodified: your organisation may
use, study and change it for its own internal business operations. That licence does not
allow you to distribute the software. You do not need to register to use it.

Paid modules and partner services are offered by Omnitrex under separate agreements
(the Module EULA, the Neleus Registration Terms and the partner terms). They do not
change the licence of the core. The names Neleus, Neleus OS and OmniVault are among the
Neleus Marks (see [TRADEMARKS.md](TRADEMARKS.md)).

neleus-os is not open source. The [licence FAQ](LICENSING.md) answers common questions in
plain words; LICENSE.md governs, not this summary or the FAQ. Third-party components keep
their own licences, listed in [NOTICE](NOTICE). Viewing or forking this repository on
GitHub under GitHub's terms is not a licence to use, run or change the software; that
needs LICENSE.md.

Licensor: Omnitrex (KvK 99586355), the Netherlands.
Licence questions and written notices
under the licence: info@neleus.eu.

## Contributing

We do not accept external contributions at this time. See [CONTRIBUTING.md](CONTRIBUTING.md). Please report
security issues as described in [SECURITY.md](SECURITY.md).
