import { SimulationCanvas } from './scene/SimulationCanvas'
import { TopBar } from './ui/TopBar'

export default function App() {
  return (
    <main className="relative h-full w-full overflow-hidden bg-base">
      <div className="absolute inset-0">
        <SimulationCanvas />
      </div>
      <TopBar />
    </main>
  )
}
