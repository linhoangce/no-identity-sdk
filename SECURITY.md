# Security

This is an early preview intended for synthetic testing only. Do not use it with real identities or real bookings.

## Reporting a vulnerability

Report suspected vulnerabilities privately through GitHub: open the repository's **Security** tab and choose **Report a vulnerability**, or go to [new security advisory](https://github.com/linhoangce/no-identity-sdk/security/advisories/new). GitHub describes the process in [Privately reporting a security vulnerability](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability).

Do not open a public issue for a vulnerability. Do not include real identity values, credentials, wallet payloads, share links or live keys in any report; send a minimized description and synthetic reproduction steps.

## Security model

The agent must not receive identity values. The booking provider owns decryption, issuer trust, storage, retention and its reservation sink. The [booking provider quickstart](docs/provider-quickstart.md) lists what a provider needs before handling real data.
