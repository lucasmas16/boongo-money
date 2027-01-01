import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { applyTheme, storedTheme } from './store/theme.ts'

// aplica o tema salvo antes de montar para evitar flash
applyTheme(storedTheme())

if (import.meta.env.DEV) {
  document.documentElement.dataset.bgmSelfTest = 'loading'
  void import('./lib/testkit')
    .then(({ runSelfTest }) => {
      const target = window as unknown as Record<string, unknown>
      const current = target.__bgm && typeof target.__bgm === 'object' ? target.__bgm : {}
      target.__bgm = { ...(current as Record<string, unknown>), selfTest: runSelfTest }
      let runner = document.querySelector<HTMLButtonElement>('[data-bgm-self-test-runner]')
      if (!runner) {
        runner = document.createElement('button')
        runner.type = 'button'
        runner.textContent = 'Executar autotestes'
        runner.dataset.bgmSelfTestRunner = 'true'
        Object.assign(runner.style, {
          position: 'fixed',
          right: '5px',
          bottom: '5px',
          width: '10px',
          height: '10px',
          opacity: '0.01',
          zIndex: '2147483647',
        })
        document.body.appendChild(runner)
      }
      runner.onclick = () => {
        runner!.dataset.status = 'running'
        delete runner!.dataset.result
        void runSelfTest().then(
          (report) => {
            runner!.dataset.status = 'complete'
            runner!.dataset.result = JSON.stringify(report)
          },
          (error) => {
            runner!.dataset.status = 'error'
            runner!.dataset.result = JSON.stringify({ error: error instanceof Error ? error.message : String(error) })
          },
        )
      }
      document.documentElement.dataset.bgmSelfTest = 'ready'
    })
    .catch((error) => {
      document.documentElement.dataset.bgmSelfTest = 'error'
      console.error('Falha ao carregar os autotestes.', error)
    })
  void import('./lib/devtools')
    .then((m) => m.installDevtools())
    .catch((error) => console.error('Falha ao carregar ferramentas de desenvolvimento.', error))
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
