# Store

The Store tab lists environments, agents, panels and voices. Today it reads
`workstation/store/catalog.json`, which ships with the repository, and marks
what is installed on your machine.

## Catalog entries

```json
{
  "slug": "sump09",
  "kind": "environment",
  "category": "Environments",
  "name": "Sump 09 · Bypass Exchange",
  "description": "A municipal pumping station with a limb repair shop.",
  "publisher": "team",
  "price": "Free",
  "installPath": "environments/sump09",
  "thumbnail": "/environments/sump09/thumbnail.jpg",
  "icon": "env"
}
```

- `kind`: `environment` (the Store's **Use** loads it), `agent` (**Use** puts
  it in the scene), or anything else (shown as installed or with its price).
- `installPath`: the folder under `workstation/` that holds it. If that folder
  exists, the item shows as installed.
- `url`: for items not in the repository, a page where people can get them.
- `publisher`: `team` or `community`.

## Adding something

Open a pull request that adds the asset under `workstation/environments/<slug>/`
or `workstation/shells/<slug>/` and an entry in `catalog.json`. Assets must be
yours to share or carry a license that allows redistribution (CC0 or similar).
Do not add models or animations from services whose terms forbid
redistribution (for example raw Mixamo downloads).

Paid and hosted community listings are planned; until then, link external
items with `url`.
