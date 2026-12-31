# Security

This package decides whether a signed ACT act is allowed and whether a ledger adds up. Please report anything
that could make it accept an act it should refuse, or show two people different ledgers as the same.

**Report privately through GitHub:** on this repository, open **Security**, then **Report a vulnerability**. Only
the maintainers see the report. Please do not open a public issue.

We acknowledge a report within 3 working days and tell you what we will do about it. A fix that concerns
security is published as a GitHub security advisory on this repository, naming the versions affected and the
version that fixes it. The latest release receives security fixes.

`npm audit` and dependency bots do not see this package, because it installs from git.

`trials/` is not part of the package, has had no review and must not be used for a real ledger.
