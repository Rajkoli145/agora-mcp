# Thirty-minute production-plan implementation checkpoint

Date: 2026-12-22. Scope: company-managed local pilot foundations.
**Not a production release or completed hosted SaaS.**

| Area | Implemented and tested locally | Remaining release gate |
| --- | --- | --- |
| State baseline | Transactional migrations, protected local execution lock, verified backup/restore tests | Clean registry install, container execution, CI on pushed release |
| Customer input | Operator JSON/text import, persistent immutable revisions, strict limits, meeting discovery, paged retrieval | Authorized real transcript staging and model extraction evaluation |
| Reviewed actions | Existing preview/commit/digest flow, client scoping, source-change rejection, write-disable switch | Human identity and privilege separation; self-service OAuth if required |
| Recovery | Durable receipts, replay protection, uncertain-outcome blocking, retained approval revocation | Authenticated recovery operations, cross-meeting task identity, retention policy |
| Pilot operations | Redacted local doctor, structured tool logs, operations report, onboarding guide, complete simulated customer rehearsal | External monitoring/alert delivery, support/backup objectives, security review and staging signoff |

## Run now

```sh
npm run check
npm run demo:customer
npm run doctor
```

The automated rehearsals use fictional input and fake provider ports; they do not
call an AI model or assess real extraction quality. Doctor checks local configuration
without sending Google/Slack requests and always reports production readiness as false.

See [customer pilot](customer-pilot.md) for transcript import and the complete
review/approval/commit/digest sequence. Existing live demo state must be preserved;
stop old workers and back up before starting the migrated build.

## Next release work, in order

1. Choose an identity/reviewer design and isolate agent privileges from approval,
   state modification, and credential access. This is required before customer writes.
2. Rehearse with an authorized customer's transcript and dedicated staging
   Sheet/channel. Label expected commitments and score owner/date/evidence/duplicate
   decisions; include ambiguous language and prompt-injection text.
3. Run clean install, Docker smoke and CI from the exact release commit in a
   network-enabled environment. Review dependencies and image contents.
4. Agree retention, backup/restore, support and operational monitoring. Test provider
   revocation and unknown-outcome recovery, then sign off a limited pilot.
5. Implement hosted tenant identity, OAuth, shared durable jobs/storage and tenancy
   tests only if hosted multi-company delivery is selected. No remote endpoint exists.

This checkout has not been committed, pushed or deployed by this session. The
execution environment makes `.git` read-only and blocks registry/Docker validation.

## Subsequent implementation

Structured tool logs now record generated request IDs, safe receipt IDs, outcomes,
replays and duration on stderr. A client-scoped read-only operations report flags
pending, failed and unknown effects without recovery side effects. See
[monitoring and incident triage](operations-monitoring.md).

Push requested, but staging failed with `.git/index.lock: Operation not permitted`.
No commit or push occurred. A repeated clean-install check failed because this
session cannot resolve registry.npmjs.org; registry verification remains pending.
Identity/deployment selection has been requested before implementing the login
and separate human-reviewer boundary.
