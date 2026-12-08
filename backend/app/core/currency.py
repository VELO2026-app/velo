# =============================================================================
# VELO Backend -- the instance's currency (BE-295)
# =============================================================================
#
# One currency per instance, a param of the passport (CURRENCY,
# params.velo.CURRENCY): VELO's prod is in euros, Goodo's in hryvnias (owner,
# 06.12.2026). There is no default: an instance without it does not start
# (config.py). Inside velo the code is lowercase ISO 4217 everywhere -- the
# passport, the database, the API, the frontend's /config.json; the records
# money already holds are `eur`, and the owner ruled the prod stays in euros
# without a data migration. Uppercase is velpay's form, at its border only.
#
# KNOWN CEILING -- the currencies velo accepts are those with two decimal
# places, and of those only the two the instances use.
#   1. Mechanics: velo writes and reads money as two decimals of the unit --
#      `/ 100:.2f` in the notifications, `toFixed(2)` and the decimal-string
#      parsing of the frontend (utils/currency.ts), minimumFractionDigits: 2
#      in formatMoney. A currency with zero or three decimals (JPY, KWD)
#      would show and parse amounts a hundred or ten times off.
#   2. Status: acknowledged by design.
#   3. Task: none -- no instance asks for such a currency; BE-295 set the list
#      to the currencies of the two instances.
#   4. Trigger: a passport that needs a currency outside INSTANCE_CURRENCIES.
#   5. Agreed fix: the number of decimals of each currency (ISO 4217) taken
#      into every formatting and parsing place above, then the code added
#      here with a test.
#   6. Rejected: a table of every two-decimal ISO code -- it would declare
#      currencies nobody has run; a default currency -- owner ruling: none.
# =============================================================================

INSTANCE_CURRENCIES: frozenset[str] = frozenset({"eur", "uah"})
