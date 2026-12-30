# =============================================================================
# VELO Backend -- the instance's currency (BE-295, BE-456)
# =============================================================================
#
# One currency per instance, a param of the passport (CURRENCY,
# params.velo.CURRENCY). There is no default: an instance without it does not
# start (config.py). Inside velo the code is lowercase ISO 4217 everywhere --
# the passport, the database, the API, the frontend's /config.json. Uppercase
# is velpay's form, at its border only.
#
# WHICH ONE: any currency of ISO 4217 with two decimals (owner, 30.12.2026).
# There is no list of velo's currencies: MINOR_UNITS is the standard's own
# table, and the rule over it is the number of decimals (currency_problem).
#
# The records of money keep the currency they were written in; balances,
# prices and ledgers have none and are read in the instance's (owner,
# 30.12.2026). What the start does with money recorded in another currency:
# core/currency_guard.py.
#
# KNOWN CEILING -- a currency without exactly two decimals is refused at the
# start.
#   1. Mechanics: velo writes and reads money as two decimals of the unit --
#      `/ 100:.2f` in the notifications, `toFixed(2)` and the decimal-string
#      parsing of the frontend (utils/currency.ts), minimumFractionDigits: 2
#      in formatMoney. An amount in a currency with zero, three or four
#      decimals (JPY, KWD, CLF) would show and parse ten or a hundred times
#      off.
#   2. Status: acknowledged by design.
#   3. Task: BE-457.
#   4. Trigger: a passport whose currency has not two decimals.
#   5. Agreed fix (BE-457): the decimals of the instance's currency, from
#      MINOR_UNITS, taken into every formatting and parsing place above; then
#      the two-decimals step of currency_problem goes.
#   6. Rejected: babel's CLDR data as the source of the decimals -- it says
#      two for a code that does not exist, lists codes no longer in use and
#      metals, and rounds RSD, ALL and others to whole units where ISO 4217
#      has two decimals; a default currency -- owner ruling: none.
# =============================================================================

import re
from typing import Final

DECIMALS: Final = 2
"""The decimals velo writes and reads money with (KNOWN CEILING above)."""

# List One of ISO 4217, "Current currency & funds code list", published
# 2026-09-17: the alphabetic code -> the decimals of its minor unit. Taken
# from velpay (backend/app/iso4217.py at the release primer.lock pins), which
# built it from the maintenance agency's list-one.xml, sha256
# 33139b438657d1cee116ba737807ea71d19d6de4b90f799a09c56f0cc6a1b0ff.
# A new edition is taken from there too: velpay refuses the invoice of a code
# it does not know. Held to velpay's table and to the frontend's decimals
# (finance/reportFormat.ts) by tests/test_be456_currency.py.
MINOR_UNITS: Final[dict[str, int]] = {
    "AED": 2,
    "AFN": 2,
    "ALL": 2,
    "AMD": 2,
    "AOA": 2,
    "ARS": 2,
    "AUD": 2,
    "AWG": 2,
    "AZN": 2,
    "BAM": 2,
    "BBD": 2,
    "BDT": 2,
    "BHD": 3,
    "BIF": 0,
    "BMD": 2,
    "BND": 2,
    "BOB": 2,
    "BOV": 2,
    "BRL": 2,
    "BSD": 2,
    "BTN": 2,
    "BWP": 2,
    "BYN": 2,
    "BZD": 2,
    "CAD": 2,
    "CDF": 2,
    "CHE": 2,
    "CHF": 2,
    "CHW": 2,
    "CLF": 4,
    "CLP": 0,
    "CNY": 2,
    "COP": 2,
    "COU": 2,
    "CRC": 2,
    "CUP": 2,
    "CVE": 2,
    "CZK": 2,
    "DJF": 0,
    "DKK": 2,
    "DOP": 2,
    "DZD": 2,
    "EGP": 2,
    "ERN": 2,
    "ETB": 2,
    "EUR": 2,
    "FJD": 2,
    "FKP": 2,
    "GBP": 2,
    "GEL": 2,
    "GHS": 2,
    "GIP": 2,
    "GMD": 2,
    "GNF": 0,
    "GTQ": 2,
    "GYD": 2,
    "HKD": 2,
    "HNL": 2,
    "HTG": 2,
    "HUF": 2,
    "IDR": 2,
    "ILS": 2,
    "INR": 2,
    "IQD": 3,
    "IRR": 2,
    "ISK": 0,
    "JMD": 2,
    "JOD": 3,
    "JPY": 0,
    "KES": 2,
    "KGS": 2,
    "KHR": 2,
    "KMF": 0,
    "KPW": 2,
    "KRW": 0,
    "KWD": 3,
    "KYD": 2,
    "KZT": 2,
    "LAK": 2,
    "LBP": 2,
    "LKR": 2,
    "LRD": 2,
    "LSL": 2,
    "LYD": 3,
    "MAD": 2,
    "MDL": 2,
    "MGA": 2,
    "MKD": 2,
    "MMK": 2,
    "MNT": 2,
    "MOP": 2,
    "MRU": 2,
    "MUR": 2,
    "MVR": 2,
    "MWK": 2,
    "MXN": 2,
    "MXV": 2,
    "MYR": 2,
    "MZN": 2,
    "NAD": 2,
    "NGN": 2,
    "NIO": 2,
    "NOK": 2,
    "NPR": 2,
    "NZD": 2,
    "OMR": 3,
    "PAB": 2,
    "PEN": 2,
    "PGK": 2,
    "PHP": 2,
    "PKR": 2,
    "PLN": 2,
    "PYG": 0,
    "QAR": 2,
    "RON": 2,
    "RSD": 2,
    "RUB": 2,
    "RWF": 0,
    "SAR": 2,
    "SBD": 2,
    "SCR": 2,
    "SDG": 2,
    "SEK": 2,
    "SGD": 2,
    "SHP": 2,
    "SLE": 2,
    "SOS": 2,
    "SRD": 2,
    "SSP": 2,
    "STN": 2,
    "SVC": 2,
    "SYP": 2,
    "SZL": 2,
    "THB": 2,
    "TJS": 2,
    "TMT": 2,
    "TND": 3,
    "TOP": 2,
    "TRY": 2,
    "TTD": 2,
    "TWD": 2,
    "TZS": 2,
    "UAH": 2,
    "UGX": 0,
    "USD": 2,
    "USN": 2,
    "UYI": 0,
    "UYU": 2,
    "UYW": 4,
    "UZS": 2,
    "VED": 2,
    "VES": 2,
    "VND": 0,
    "VUV": 0,
    "WST": 2,
    "XAD": 2,
    "XAF": 0,
    "XCD": 2,
    "XCG": 2,
    "XOF": 0,
    "XPF": 0,
    "YER": 2,
    "ZAR": 2,
    "ZMW": 2,
    "ZWG": 2,
}

# The codes of the same list with no minor unit (N.A.): precious metals, bond
# market units, units of account, the code for tests, "no currency".
NOT_MONEY: Final = frozenset(
    {
        "XAG",
        "XAU",
        "XBA",
        "XBB",
        "XBC",
        "XBD",
        "XDR",
        "XPD",
        "XPT",
        "XSU",
        "XTS",
        "XUA",
        "XXX",
    }
)

_FORM = re.compile(r"[a-z]{3}")


def currency_problem(code: str) -> str | None:
    """Why `code` cannot be an instance's currency; None when it can."""
    if not _FORM.fullmatch(code):
        return "a currency is a code of ISO 4217: three lowercase letters, no spaces"
    iso = code.upper()
    if iso in NOT_MONEY:
        return f"{iso} has no minor unit in ISO 4217: it is not money"
    decimals = MINOR_UNITS.get(iso)
    if decimals is None:
        return f"{iso} is not a current code of ISO 4217"
    if decimals != DECIMALS:
        return (
            f"{iso} has {decimals} decimals in ISO 4217, "
            f"velo takes a currency with {DECIMALS} (BE-457)"
        )
    return None
