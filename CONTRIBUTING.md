# Contributing

We do not accept outside contributions to neleus-os at present. Please do not open pull
requests. You are welcome to open an issue to report a bug or suggest an improvement.
By sending feedback you agree that Omnitrex may use it freely, without crediting or paying
you. Report security issues privately as described in SECURITY.md, or by e-mail to
info@neleus.eu.

## Running the tests

`npm run check` in the Neleus folder runs the checks of an install, the unit tests included. The unit tests
need no database.

The integration tests of the server (`cd apps/api && npm run test:integration`) create test tenants and
audit entries, which cannot be deleted from a vault afterwards. They therefore refuse the database of a
working install, and `npm run setup` does not prepare a database for them. To run them you need a second,
empty database whose name has the word `scratch`, `test` or `tests` set off by underscores (for example
`neleus_scratch`), prepared the way setup prepares the
vault database: the runtime role and its grants (`ops/db/roles`), the schema (`npx prisma migrate deploy`)
and the reference domains (`npx tsx prisma/seed-domains.ts`). Set `DATABASE_URL` to the runtime role and
`MIGRATION_DATABASE_URL` to the owner role on that database, for that command only. Never point either at
the vault.
