import json
import logging
import os

import requests

from odoo import _, api, fields, models
from odoo.exceptions import UserError
from odoo.tools import SQL

_logger = logging.getLogger(__name__)


class PolicyPassage(models.Model):
    """The company's own rules, searchable by meaning in Arabic and English. Vectors live in this same PostgreSQL
    database (pgvector), next to full text and trigram search, so there is no second store to keep in step."""
    _name = "sova.policy.passage"
    _description = "Company policy"
    _inherit = ["mail.thread"]
    _order = "code"

    code = fields.Char("Number", required=True)
    name = fields.Char("Title", required=True, translate=True, tracking=True)
    body_en = fields.Text("English", required=True, tracking=True)
    body_ar = fields.Text("Arabic", tracking=True)
    role_id = fields.Many2one("sova.role.profile", "Owned by")

    _code_unique = models.Constraint("UNIQUE(code)", "Each policy has its own number.")

    def init(self):
        self.env.cr.execute("""
            ALTER TABLE sova_policy_passage ADD COLUMN IF NOT EXISTS embedding vector(1024);
            ALTER TABLE sova_policy_passage ADD COLUMN IF NOT EXISTS words tsvector
              GENERATED ALWAYS AS (to_tsvector('simple', coalesce(body_en,'') || ' ' || coalesce(body_ar,''))) STORED;
            CREATE INDEX IF NOT EXISTS sova_policy_passage_vec ON sova_policy_passage USING hnsw (embedding vector_cosine_ops);
            CREATE INDEX IF NOT EXISTS sova_policy_passage_words ON sova_policy_passage USING gin (words);
        """)

    def _embed(self, texts):
        url = os.environ.get("AGENTOPS_EMBED_URL")
        if not url:
            raise requests.RequestException("no embedding service")
        res = requests.post(url, json={"model": "bge-m3", "input": texts}, timeout=20)
        res.raise_for_status()
        return [json.dumps(v) for v in res.json()["embeddings"]]

    def action_index(self):
        for p, v in zip(self, self._embed([f"{p.with_context(lang='en_US').name}. {p.body_en} {p.body_ar or ''}" for p in self]) if self else []):
            self.env.cr.execute(SQL("UPDATE sova_policy_passage SET embedding = %s::vector WHERE id = %s", v, p.id))

    @api.model_create_multi
    def create(self, vals_list):
        res = super().create(vals_list)
        res.flush_recordset()
        res.action_index()
        return res

    def write(self, vals):
        res = super().write(vals)
        if set(vals) & {"name", "body_en", "body_ar"}:
            self.flush_recordset()
            self.action_index()
        return res

    @api.model
    def search_policy(self, query, limit=3):
        """Meaning first, exact words second. Returns the passage with its number, so an answer can name its source."""
        self.check_access("read")
        try:
            vec = self._embed([query])[0]
        except requests.RequestException as e:
            _logger.warning("Embedding service: %s", type(e).__name__)
            raise UserError(_("The policy search is not available right now."))
        self.env.cr.execute(SQL("""
            SELECT id, round((1 - (embedding <=> %(v)s::vector))::numeric, 3) AS meaning,
                   round(ts_rank(words, websearch_to_tsquery('simple', %(q)s))::numeric, 3) AS words
              FROM sova_policy_passage WHERE embedding IS NOT NULL
             ORDER BY 0.8 * (1 - (embedding <=> %(v)s::vector)) + 0.2 * ts_rank(words, websearch_to_tsquery('simple', %(q)s)) DESC
             LIMIT %(n)s""", v=vec, q=query, n=min(int(limit), 10)))
        rows = self.env.cr.fetchall()
        found = {p.id: p for p in self.browse([r[0] for r in rows])}
        return [{"number": found[i].code, "title": found[i].name, "text": found[i].body_en, "text_ar": found[i].body_ar or "", "meaning": float(m), "words": float(w)} for i, m, w in rows]
