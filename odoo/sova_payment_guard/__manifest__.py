{
    "name": "SOVA payment guard",
    "version": "20.0.1.0.0",
    "summary": "One payment rule for people and agents: order, receipt and bank account are checked before a supplier is paid",
    "author": "Soventra",
    "website": "https://soventraholdings.com",
    "depends": ["sova_role_profiles", "purchase_stock", "account"],
    "data": ["views/payment_guard.xml"],
    "assets": {"web.assets_backend": ["sova_payment_guard/static/src/*"]},
    "license": "LGPL-3",
}
