import io
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from PIL import Image

from payflow_ai.invoice_extraction import InvoiceSuggestions
from payflow_ai.main import app


SECRET = "synthetic-invoice-transport-secret-for-tests"
PATH = "/internal/invoices/extract"


class InvoiceExtractionTest(unittest.TestCase):
    @patch.dict("os.environ", {"INVOICE_EXTRACTION_SECRET": SECRET})
    @patch("payflow_ai.invoice_extraction.suggest")
    def test_authentication_and_image_and_scanned_pdf_normalization(self, suggest):
        suggest.return_value = InvoiceSuggestions(number="REVIEW-42", items=[])
        with io.BytesIO() as png, io.BytesIO() as pdf, Image.new("RGB", (400, 300), "white") as image:
            image.save(png, format="PNG")
            image.save(pdf, format="PDF")
            sources = [("image/png", png.getvalue()), ("application/pdf", pdf.getvalue())]
        with TestClient(app) as client:
            for media_type, source in sources:
                headers = {"Authorization": f"Bearer {SECRET}", "Content-Type": media_type}
                self.assertEqual(client.post(PATH, headers={"Content-Type": media_type}, content=source).status_code, 401)
                self.assertEqual(client.post(PATH, headers={**headers, "Origin": "http://localhost"}, content=source).status_code, 403)
                self.assertEqual(client.post(PATH, headers=headers, content=b"invalid file").status_code, 422)
                result = client.post(PATH, headers=headers, content=source)
                self.assertEqual(result.status_code, 200, result.text)
                self.assertEqual(result.json()["number"], "REVIEW-42")
        self.assertEqual(suggest.await_count, 2)
        for call in suggest.await_args_list:
            self.assertTrue(call.args[0][0]["image_url"]["url"].startswith("data:image/jpeg;base64,"))
