import { useState } from 'react';
import SurvivorsGame from './game/SurvivorsGame';
import AtomSoundLab from './sound/AtomSoundLab';
import './App.css';

// Open Sound Lab automatically only in dev builds with ?lab=1.
const LAB_DEFAULT_OPEN = import.meta.env.DEV
  && new URLSearchParams(window.location.search).get('lab') === '1';

function App() {
  const [labOpen, setLabOpen] = useState(LAB_DEFAULT_OPEN);

  return (
    <>
      <div className="app-root">
        <SurvivorsGame />
        {labOpen && <AtomSoundLab onContinue={() => setLabOpen(false)} />}
      </div>
    </>
  );
}

export default App;
