# Import your data (guided import)

Open it from Accounts > Import your data (or More on a phone). It is one stream with six steps. A step opens only when the earlier ones are done, and a locked step says why.

| Step | You do | The app does | Check afterwards |
|---|---|---|---|
| 1 Safety | Download a backup in Settings. If test data is flagged, use Reset data. | Reads the date of the last backup downloaded in this browser (must be within 7 days). Flags Plaid sandbox banks and accounts. | Backup date is recent. No test warning. |
| 2 Accounts | Add every account with its last 4 digits and opening balance. Say how each is filled: CSV file or bank feed. | Needs last 4 for every account except cash. | The list matches your real accounts. |
| 3 Connect banks | Pick how far back to read (90 days, 1 year, 2 years), then connect each bank. Link each listed account to its bank account. | Creates the bank accounts, reads posted transactions, and merges a listed account into its bank twin (same last 4). | Each bank account shows the right last 4 and a plausible first date. |
| 4 Upload files | Add CSV files one at a time, check the column map and the money in / money out counts. | Matches rows to accounts, leaves out rows the bank feed already covers, skips exact repeats. Flip buttons fix a wrong sign for one row or all rows of one sign. | The per-account table shows the right first and last dates. |
| 5 Check duplicates and transfers | Tick the suggested transfer pairs and press the button. Clear possible duplicates in Review. | Suggests pairs of opposite amounts in two of your accounts within 3 days. Marks both rows as Transfer only when you press the button. | The pairs list is empty or only holds real expenses. |
| 6 Finish | Clear Review, reconcile each account to a statement. | Links to each. | Differences are 0.00. |

## Rules to know

- Bank first, files second. A file row dated on or after the first bank-feed row for that account is left out (you can tick it to include it).
- A bank history length cannot be made longer later for the same connection. Banks may send less than you ask for.
- Linking merges the account you listed into the bank account. It is refused if that account has reconciled rows or touches a closed month, so link before you reconcile or close.
- Transfers are never marked on their own. A pair in a closed month is skipped.
- Progress is remembered in this browser, per business.

## Settings

- `PLAID_REDIRECT_URI` (Cloudflare variable on the ledgerline-ai Worker): the Books address Plaid sends you back to after a bank that uses OAuth, for example `https://books.example.com/import`. Add the same address to the allowed redirect list in the Plaid dashboard. Empty means it is not sent.
- `BANK_FIRST_SYNC_DAYS` stays as the default when no choice is made.

## Not covered

Plaid OAuth return and a real bank were not tested. The no-test-data check is a name-based hint, not proof.
