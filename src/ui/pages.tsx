import { Fresh } from './Fresh';
import { AddPage } from './Add';
import { AnalysisPage } from './Analysis';
import { GameViewPage } from './GameView';
import { LibraryGamePage, MasterGamePage, MastersPage } from './Masters';
import { GamesPage } from './Games';
import { PlayPage } from './Play';
import { ExtendPage } from './Extend';
import { BuildPage } from './BuildGuide';
import { DrillPage } from './Drill';
import { GroupPage } from './Group';
import { Home } from './Home';
import { LearnPage } from './Learn';
import { OpeningPage } from './OpeningPage';
import { ProblemsPage } from './Problems';
import { RepertoirePage } from './Repertoire';
import { CleanUpPage } from './CleanUp';
import { TacticsPage } from './Tactics';
import type { Route } from './routes';
import { SettingsPage } from './Settings';

/** Maps the current route to its screen. */
export function Screen({ route }: { route: Route }) {
  switch (route.name) {
    case 'home':
      return <Home />;
    case 'repertoire':
      return <RepertoirePage />;
    case 'tactics':
      return <TacticsPage route={route} />;
    case 'group':
      return <GroupPage path={route.path} />;
    case 'opening':
      return <OpeningPage id={route.id} switchColor={route.switchColor} />;
    case 'add':
      return <AddPage prefill={route.prefill} kind={route.kind} />;
    case 'learn':
      return (
        <Fresh ids={[route.id]}>
          <LearnPage id={route.id} focusNode={route.focusNode} />
        </Fresh>
      );
    case 'drill':
      return (
        <Fresh ids={route.ids}>
          <DrillPage ids={route.ids} free={route.free} practice={route.practice} />
        </Fresh>
      );
    case 'build':
      return <BuildPage path={route.path} color={route.color} />;
    case 'extend':
      return (
        <Fresh ids={[route.id]}>
          <ExtendPage id={route.id} node={route.node} />
        </Fresh>
      );
    case 'cleanup':
      return <CleanUpPage id={route.id} />;
    case 'analysis':
      return <AnalysisPage route={route} />;
    case 'play':
      return <PlayPage route={route} />;
    case 'games':
      return <GamesPage tab={route.tab} />;
    case 'game':
      return <GameViewPage id={route.id} />;
    case 'masters':
      return <MastersPage fen={route.fen} />;
    case 'masterGame':
      return <MasterGamePage id={route.id} fen={route.fen} color={route.color} modelLine={route.modelLine} />;
    case 'libraryGame':
      return <LibraryGamePage id={route.id} fen={route.fen} />;
    case 'problems':
      return <ProblemsPage />;
    case 'settings':
      return <SettingsPage />;
  }
}
