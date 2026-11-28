"""Optional local integration test: pip install playwright; installed Chrome required.
Run after npm run build. Uses an isolated headless browser and a temporary server.
"""
from functools import partial
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
from threading import Thread
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[1]
out = root / 'test-results'
out.mkdir(exist_ok=True)
class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *args): pass
server = ThreadingHTTPServer(('127.0.0.1', 0), partial(QuietHandler, directory=str(root / 'dist')))
Thread(target=server.serve_forever, daemon=True).start()
errors = []
try:
    with sync_playwright() as p:
        browser = p.chromium.launch(channel='chrome', headless=True)
        context = browser.new_context(viewport={'width': 1100, 'height': 900}, accept_downloads=True)
        page = context.new_page()
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(f'http://127.0.0.1:{server.server_port}')
        expect(page.get_by_text('Lokal gespeichert', exact=True)).to_be_visible()
        page.screenshot(path=str(out / 'desktop.png'), full_page=True)
        page.get_by_role('button', name='Antwort klären', exact=True).click()
        page.get_by_label('Begründung', exact=True).fill('Nach Rückfrage ist der Speicher stillgelegt.')
        page.get_by_role('button', name='Korrektur speichern').click()
        expect(page.get_by_role('alert')).to_contain_text('Antwort wählen')
        page.get_by_role('checkbox', name='Durchlauferhitzer', exact=True).check()
        page.get_by_role('button', name='Korrektur speichern').click()
        expect(page.get_by_text('Von dir geklärt', exact=True)).to_be_visible()
        page.get_by_role('button', name='Beispiel-Foto ergänzen').click()
        expect(page.get_by_text('1 von 3 Punkten', exact=True)).to_be_visible()
        page.get_by_role('button', name='Aufnehmen', exact=True).click()
        page.locator('input[type=file]').set_input_files({'name':'testbild.svg','mimeType':'image/svg+xml','buffer':b'<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="blue"/></svg>'})
        page.get_by_label('Notiz zum Besuch').fill('Offline-Test: Aufnahme bleibt erhalten.')
        expect(page.locator('.storage-state')).to_have_text('Lokal gespeichert')
        page.evaluate('navigator.serviceWorker.ready.then(() => true)')
        page.wait_for_function('navigator.serviceWorker.controller !== null')
        context.set_offline(True)
        page.reload()
        expect(page.get_by_text('Ohne Internet', exact=True)).to_be_visible()
        expect(page.get_by_text('Von dir geklärt', exact=True)).to_be_visible()
        page.get_by_role('button', name='Aufnehmen', exact=True).click()
        expect(page.get_by_label('Notiz zum Besuch')).to_have_value('Offline-Test: Aufnahme bleibt erhalten.')
        page.get_by_role('button', name='testbild.svg', exact=True).click()
        expect(page.get_by_alt_text('testbild.svg')).to_be_visible()
        page.wait_for_function('document.querySelector(".media-preview img").naturalWidth > 0')
        with page.expect_download() as download:
            page.get_by_role('button', name='Checkliste exportieren').click()
        download.value.save_as(out / 'export.json')
        import json
        exported = json.loads((out / 'export.json').read_text(encoding='utf-8'))
        if exported['answers'][0]['humanEdited'] is not True:
            raise RuntimeError('Expected humanEdited to be True')
        if 'blob' in exported['media'][0]:
            raise RuntimeError('Unexpected blob field in exported media')
        for width in [390, 320, 728]:
            page.set_viewport_size({'width':width,'height':900})
            for tab in ['Prüfen', 'Aufnehmen', 'Unser Bauplan']:
                page.get_by_role('button', name=tab, exact=False).first.click()
                if not page.evaluate('document.documentElement.scrollWidth <= innerWidth'):
                    raise RuntimeError(f'Horizontal overflow at {width}px on tab {tab}')
            page.get_by_role('button', name='Prüfen', exact=False).first.click()
            if width == 390: page.screenshot(path=str(out / 'mobile.png'), full_page=True)
        if errors:
            raise RuntimeError(f'Page errors encountered: {errors}')
        browser.close()
    print('PASS: correction, evidence, import, actual offline reload, retained media/note, export, 320/390/728px, no JS errors.')
finally:
    server.shutdown()
    server.server_close()
