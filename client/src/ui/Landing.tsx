export function Landing() {
  return (
    <main className="landing">
      <div>
        <h1 className="display"><span>The</span> <span>Epic</span> <span>Quiz</span></h1>
        <p>Wer bist du heute Abend?</p>
        <div className="links">
          <a className="btn main" href="/play">📱 Ich spiele mit</a>
          <a className="btn" href="/tv">📺 Das ist der Fernseher</a>
          <a className="btn" href="/host">🎙️ Spiel einrichten & leiten</a>
        </div>
      </div>
    </main>
  );
}
