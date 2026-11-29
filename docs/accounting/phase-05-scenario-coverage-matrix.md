# Phase 05 illustrative scenario coverage

These fixtures use disposable companies and distinctly synthetic accounting policy and approval records. Production recognition remains subject to approved accounting decisions.

| Scenario                      | Debit                      | Credit                                         | Key assertion                                                      |
| ----------------------------- | -------------------------- | ---------------------------------------------- | ------------------------------------------------------------------ |
| A Agency cash ticket sale     | Cash 1,000 MYR             | Airline payable 900 MYR and commission 100 MYR | Posting mapping, control subledger and source provenance           |
| B Agency B2B credit sale      | Agent receivable 1,000 MYR | Airline payable 900 MYR and commission 100 MYR | Two distinct control subledgers                                    |
| C Wallet top-up               | Bank 5,000 MYR             | Agent wallet liability 5,000 MYR               | Liability effect                                                   |
| D Airline deposit             | Airline deposit 10,000 MYR | Bank 10,000 MYR                                | Asset effect                                                       |
| E BSP remittance              | BSP payable 25,000 MYR     | Bank 25,000 MYR                                | BSP is distinct from direct-airline payables                       |
| F Office rent                 | Rental expense 3,500 MYR   | Bank 3,500 MYR                                 | Balanced company journal                                           |
| G Historical foreign currency | Supplier effect 1 USD      | Bank 4.42 MYR                                  | Approved 4.425 direct rate, half-even rounding, historical rate FK |
| H Full reversal               | Original credit effect     | Original debit effect                          | Exact swapped amounts, FX, dimensions and line linkage             |

The local PostgreSQL suite records the A–G fixture transaction timings and checks H with concurrent reversals. The completion report lists actual verification outcomes.
