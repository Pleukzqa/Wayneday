// Hosts, premade roster: a Google Sheet that shows the roster live (IMPORTDATA of sheet.csv), and refreshes itself
// whenever a trade goes through (a small Apps Script web app in the Sheet that Wayneday calls).
import { useState } from 'react'
import { api } from '../api.ts'
import { t } from '../shared/i18n.ts'
import type { SessionProps } from './props.ts'

const TABS: [string, () => string][] = [
  ['roster', () => t('The roster as it stands (↺ = traded)')],
  ['projected', () => t('The roster if every open trade went through')],
  ['people', () => t('Each person: shifts, what’s still unmet, trades')],
  ['trades', () => t('Every trade and where it stands')],
  ['board', () => t('The trade board')],
]

/** The Apps Script that refreshes every tab whose A1 pulls in a Wayneday sheet. */
export const SHEET_SCRIPT = `// Wayneday: refreshes this Sheet's Wayneday tabs (A1 = IMPORTDATA of …/sheet.csv) when Wayneday calls it.
// A tab that can't load (e.g. while Wayneday restarts) is tried again, up to 4 times.
function refresh() {
  var lock = LockService.getScriptLock();
  lock.waitLock(60000);
  try {
    var cells = SpreadsheetApp.getActive().getSheets().map(function (sh) { return sh.getRange('A1'); })
      .filter(function (cell) { return cell.getFormula().indexOf('/sheet.csv?tab=') >= 0; });
    for (var attempt = 0; attempt < 4 && cells.length; attempt++) {
      if (attempt) Utilities.sleep(15000);
      var v = Date.now();
      cells.forEach(function (cell) {
        cell.setFormula(cell.getFormula().replace(/&v=\\d+/, '').replace(/"\\)\\s*$/, '&v=' + v + '")'));
      });
      SpreadsheetApp.flush();
      Utilities.sleep(6000);
      cells = cells.filter(function (cell) { return /^#(N\\/A|REF!|ERROR!)/.test(cell.getDisplayValue()); });
    }
  } finally {
    lock.releaseLock();
  }
}
function doPost() { refresh(); return ContentService.createTextOutput('ok'); }
function doGet() { return doPost(); }
// Optional: run this once (▶ Run) to also refresh every 30 minutes.
function refreshEvery30Minutes() { ScriptApp.newTrigger('refresh').timeBased().everyMinutes(30).create(); }
`

export function SheetCard({ code, mutate, hook }: Pick<SessionProps, 'code' | 'mutate'> & { hook: string }) {
  const [url, setUrl] = useState(hook)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState('')
  const link = (tab: string) => `${location.origin}/api/sessions/${code}/sheet.csv?tab=${tab}`
  const copy = (key: string, text: string) =>
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(key)
      setTimeout(() => setCopied(''), 2000)
    })
  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true)
    setError(null)
    setNote(null)
    try {
      await fn()
      setNote(done)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <details className="card" id="sheet">
      <summary>
        <strong>📊 {t('Google Sheet')}</strong> <span className="muted small">{hook ? `✅ ${t('refreshes whenever a trade goes through')}` : t('show the roster live in a Google Sheet')}</span>
      </summary>
      <div className="stack-tight">
        <p className="small">
          <strong>1.</strong> {t('In a Google Sheet, put one of these in cell A1 of a tab (one tab each). Only what everyone can already see is shared: no notes or reasons.')}
        </p>
        <ul className="small">
          {TABS.map(([tab, what]) => (
            <li key={tab}>
              {what()}{' '}
              <button type="button" className="link" onClick={() => copy(tab, `=IMPORTDATA("${link(tab)}")`)}>
                {copied === tab ? `✓ ${t('Copied')}` : `📋 ${t('Copy formula')}`}
              </button>
            </li>
          ))}
        </ul>
        <p className="small">
          <strong>2.</strong> {t('To refresh it whenever a trade goes through: in the Sheet, Extensions → Apps Script, replace the code with this, and save.')}{' '}
          <button type="button" className="link" onClick={() => copy('script', SHEET_SCRIPT)}>
            {copied === 'script' ? `✓ ${t('Copied')}` : `📋 ${t('Copy the script')}`}
          </button>
        </p>
        <p className="small">
          <strong>3.</strong> {t('Deploy → New deployment → type: Web app. Execute as: Me; Who has access: Anyone. Deploy, allow access, and paste the Web app URL here.')}
        </p>
        <div className="row wrap">
          <input type="url" value={url} placeholder="https://script.google.com/macros/s/…/exec" onChange={(e) => setUrl(e.target.value)} style={{ flex: 1, minWidth: '16rem' }} />
          <button type="button" className="primary" disabled={busy || url.trim() === hook} onClick={() => void run(() => mutate(() => api.setSheetHook(code, url.trim())), url.trim() ? t('Linked. The Sheet refreshes whenever a trade goes through.') : t('Unlinked.'))}>
            {t('Save')}
          </button>
          {hook && (
            <button type="button" disabled={busy} onClick={() => void run(() => api.testSheetHook(code), t('Asked the Sheet to refresh. Look at it in a few seconds.'))}>
              🔄 {t('Refresh the Sheet now')}
            </button>
          )}
        </div>
        {note && <p className="small">{note}</p>}
        {error && <p className="error small">{error}</p>}
      </div>
    </details>
  )
}
