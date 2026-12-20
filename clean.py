import pandas as pd

TOWNS = {"madras": "chennai", "mdu": "madurai", "cbe": "coimbatore", "tiruchirappalli": "trichy"}

def parse_date(s):
    iso = pd.to_datetime(s, format="%Y-%m-%d", errors="coerce")
    return iso.fillna(pd.to_datetime(s, format="%d/%m/%Y", errors="coerce"))

def clean_phone(value):
    """10-digit number, or None if unusable."""
    d = "".join(c for c in str(value) if c.isdigit())
    if len(d) == 12 and d.startswith("91"):
        d = d[2:]
    return d if len(d) == 10 else None

def load(folder="data"):
    o = pd.read_csv(f"{folder}/outlets.csv", dtype={"Phone": str})
    town = o["Town"].str.strip().str.lower()
    o["Town"] = town.replace(TOWNS).str.title()
    o["Phone"] = o["Phone"].map(clean_phone)
    o["Outlet Name"] = o["Outlet Name"].fillna("Unnamed outlet")
    b = pd.read_csv(f"{folder}/billing-monthly.csv")
    v = pd.read_csv(f"{folder}/visit-log.csv")
    v["Date"] = parse_date(v["Visit Date"])
    d = pd.read_csv(f"{folder}/bdms.csv")
    return o, b, v, d
