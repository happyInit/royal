# Royal

여러 AI 에이전트 세션에 일을 맡기고, 결정은 사람이 단계마다 버튼으로 내리는 데스크톱 작업 앱입니다. 아직 만드는 중인 개인 프로젝트입니다.

[English](#english)

## 왜 만들었나

AI 에이전트 세션을 여러 개 띄워 일하다 보니 같은 불편이 되풀이됐습니다.

- 세션마다 따로 물어 와서 결정할 것이 한꺼번에 몰립니다.
- 시스템이 어떻게 생겼는지, 지난번에 무엇을 정했는지를 일할 때마다 다시 찾습니다.
- 글로만 정해 둔 규칙은 세션이 길어지면 빠뜨립니다.

진행 표, 세션 사이 메시지, 점검표를 손으로 맞춰 쓰던 방식을 앱 하나로 굳히려고 만들었습니다.

## 추구하는 것

- **결정은 사람이, 정리는 앱이.** 일을 단계(Preflop → Flop → Turn → River → Showdown)로 나누고, 일의 중요도만큼만 묻습니다. 추천과 근거를 함께 보여 주고, 사람은 버튼(Call · Raise · Check · Fold)으로 고릅니다. 결정을 대신하지 않고, 결정할 자리와 근거를 정리합니다.
- **기억은 앱이 쥔다.** 레포와 문서에서 프로젝트의 사실(SSOT)을 모아 두고, 에이전트가 일할 때 바로 꺼내 쓰게 합니다.
- **규칙은 프로그램이 지킨다.** 단계 순서 같은 규칙을 AI의 기억에 맡기지 않고 코드와 버튼이 지킵니다.
- **에이전트는 바꿔 끼운다.** 앱이 위에 있고 에이전트는 부품입니다. 지금은 Claude Code를 먼저 붙였습니다. 앱은 깔려 있는 에이전트를 실행만 하고, 에이전트의 로그인 정보를 받거나 저장하지 않습니다.
- **특정 일에 묶지 않는다.** 만든 사람은 인프라 일에 쓰지만, 누구나 자기 프로젝트에 맞춰 쓸 수 있게 만듭니다.
- **넣기 전에 잰다.** 지도 같은 장치가 값을 하는지 같은 물음을 다시 풀려 견주고, 쓰는 동안의 숫자를 셉니다. 값을 못 하는 규칙과 장치는 줄입니다.

자세한 기준은 [제품 원칙](docs/PRODUCT.md), [설계 원칙](docs/DESIGN.md), [보안](docs/SECURITY.md)에 있습니다.

## 지금 되는 것

일 맡기기

- 에이전트 등록, 세션, 터미널(내 셸 탭과 판마다의 셸)
- 대장 AI Iris와 이야기하는 창. 판에서 생긴 곁가지 일은 Iris에게 넘기고, 답하실 때까지 왼쪽 목록에서 그 판 밑에 보입니다. 대화는 날마다 새로 시작하고(새벽 4시에 바뀜), Royal이 그날 첫 말 앞에 열린 판, 내 차례, 답을 기다리는 곁가지를 알려 줍니다.
- 판(board): 일 하나에 에이전트 세션 하나, 단계와 버튼. 판마다 자기 폴더를 받습니다. 길어진 판은 하던 명령이나 고침 하나까지 끝내고 정리한 뒤 새 세션이 이어받습니다. 정한 것과 진행은 판 폴더의 파일에 남고, 그 파일이 길어지면 그때의 글을 옆 파일에 통째로 남겨 두고, 새 세션이 다 받을 만큼 짧게 새로 씁니다.
- 저마다 따로 넣는 조각이 여럿인 큰 일은 스텝으로 나눕니다. 판이 낸 스텝 목록을 Call로 정하면 스텝마다 단계를 한 번씩 지나고, 카드가 몇 번째 스텝인지 보여 줍니다.
- 슬랙 글타래에서 Iris를 불러 판 열기(선택)
- 머지나 승인처럼 내가 직접 할 일을 기다리는 판은 내 차례로 올라와 소리로 한 번 알립니다. 동료의 검토처럼 다른 사람이 할 일을 기다릴 때도 올라오고, 그 사람에게 보낼 말을 카드에서 복사할 수 있습니다. 판은 뒤에서 지켜보다가, 그 일이 되면 스스로 이어 갑니다.
- 예약: 정해 둔 요청을 매일, 평일, 매주, 또는 정한 날에 한 번 새 판으로 엽니다. 왼쪽 목록의 '예약'에서 넣고 끄고 지웁니다. Iris에게 말로 맡겨도 되고, 그때는 확인하신 뒤에만 들어갑니다. 읽기만 하는 일은 결과까지 보고하고, 무엇을 바꿔야 하면 멈추고 묻습니다. 앱이 열려 있고 컴퓨터가 깨어 있을 때 엽니다. 놓친 것은 가장 최근 것 하나만 열고, 앞 판이 끝나지 않았으면 열지 않습니다.
- 하루 마무리: Showdown에서 기다리는 판 가운데 고른 것을 한 번에 끝내고 쉬는 세션을 닫습니다. 다음 날 인사에서 열려 있던 판을 그 자리 그대로 엽니다.
- 판이 끝나면 그 판의 폴더를 치웁니다. 시험하려고 만든 것이 모이는 리허설 자리는 통째로 지우고, 그 밖에서는 설치된 꾸러미와 원격에 다 있는 레포 복사본처럼 다시 받을 수 있는 것만 지우고, 확인이 안 되는 것은 남깁니다.

기억

- 이 컴퓨터의 레포를 찾아 등록하고, AI가 레포마다 설명을 다는 것. AWS 계정은 읽기만 합니다.
- 지도(시험 중): 레포 사이의 연결을 읽어 만들고, 선마다 근거(파일과 줄)와 확인한 날을 남깁니다. 라우팅 설정에 적힌 주소를 쓰는 곳도 찾아, 부름인지 허용 목록인지 링크인지 함께 적습니다. 레포에 새 커밋이 와도 줄이 그대로면 앞에 정한 연결을 그대로 두고, 새로 생기거나 바뀐 줄만 AI에게 묻습니다.
- 판은 작업 폴더 밖에서 이어지는 것을 찾거나 어느 레포를 볼지 모를 때, 그리고 무언가를 바꾸기 전에 지도에 묻습니다. Iris는 짧은 물음에 지도로 답합니다. 지도는 낱말 하나를 항목 이름, 선이 가리키는 이름, 파일 경로, 근거 줄에서 찾습니다. 지도에 없는 말은 Royal이 받아 둔 레포의 파일에서 글자 그대로 찾아 어느 레포에 적혀 있는지 알려 줍니다. 줄의 내용은 가져오지 않습니다.

재기

- 한 주의 숫자: 내가 판을 바로잡은 횟수, 답 하나와 판 하나가 걸린 시간, 판 하나에 내가 답한 횟수, 부름 하나가 읽은 양, 되돌린 변경
- 같은 물음을 조건 하나만 바꿔 다시 풀려 보기(선택)

아직 초기라 자주 바뀝니다. 화면은 한국어뿐이고 macOS에서만 써 봤습니다.

## 실행

Node.js와 Claude Code가 깔려 있어야 합니다.

```
npm install
npm start
```

처음 실행할 때 Electron을 내려받느라 조금 걸립니다. `npm install`에서 설치 스크립트 경고가 나와도 그대로 실행됩니다.

### 이 맥에 앱으로 두기

```
npm run package
tools/install-local.sh
```

`npm run package`가 `out/`에 Royal.app을 만들고, `tools/install-local.sh`가 그것을 `~/Applications`에 넣고 엽니다. 넣기 전에 앱 자료를 백업하고, 앞의 판은 Royal.prev.app으로 남깁니다(`--rollback`으로 되돌림). 앱도 하루에 한 번 앱 자료 폴더의 `backups`에 백업하고, 최근 두 벌과 지난 이레의 하루 한 벌씩, 그리고 지금은 지운 판의 기록이 든 것을 남깁니다. 서명하지 않으므로 그 앱을 만든 맥에서만 씁니다.

### 판 폴더

판을 열면 Royal이 `~/.royal/boards` 아래에 그 판의 폴더를 하나 만들어 에이전트에게 줍니다. 에이전트는 받은 레포 복사본과 시험 결과를 작업 폴더가 아니라 그곳에 둡니다. 자리는 로그인 목록의 '판 폴더 자리'에서 바꿉니다.

시험하려고 만드는 것(고쳐 볼 레포 복사본, 원격 대신 쓰는 것, 꾸러미, 캐시, 기록)은 그 폴더 안의 리허설 자리(`trial`)에 모읍니다. 판이 끝나면 안에 무엇이 있든 묻지 않고 지우니, 남길 것은 그 밖에 둡니다. 두 가지만 챙깁니다.

- 자리 밖의 것이 그 안의 레포에 기대고 있으면(그 레포의 작업 트리이거나, 파일을 빌려 쓰거나, 그것을 원격으로 쓰면) 그 레포의 git 폴더는 남기고 카드에 적습니다. 다른 판의 폴더에서 기대는 것까지는 알지 못합니다.
- 어느 원격에도 없는 커밋은 지우기 전에 앱 자료 폴더의 `cleaned/b<번호>-commits`에 git 묶음 파일(bundle)로 건져 둡니다(복사본 하나에 20MB, 모두 200MB까지). 못 건진 것은 그 폴더의 `not-kept.txt`에 적고 카드에 보입니다. 커밋하지 않은 변경과, 원격이 없거나 시험용 가짜 원격만 쓰는 복사본의 커밋은 건지지 않습니다. 되살리려면 그 레포를 새로 받아, 그 안에서 `git bundle list-heads <파일>`로 든 것의 이름을 보고 `git fetch <파일> <이름>:rescued`로 꺼냅니다.

그 안에서 돌고 있는 것이 있거나, 다른 디스크가 걸려 있거나, 커밋을 건져 둘 자리가 없으면 한 시간마다 다시 보고, 판이 끝난 지 하루가 지나면 그대로 지웁니다. 하루 넘게 남은 것이 몇 개인지는 카드에, 디스크가 하루 사이 20GB 넘게 줄었으면 아침 인사에 보입니다.

그 밖에서는 판이 끝날 때(Showdown에서 끝내기, Fold) 다시 받을 수 있는 것만 지웁니다.

- 설치하거나 내려받은 것: `package.json`과 잠금 파일이 옆에 있는 `node_modules`, 필요한 꾸러미 목록이 옆에 있는 Python 가상 환경, npm · Yarn · pnpm의 내려받기 캐시, `__pycache__`, `.terraform/providers`. 설치가 끝난 뒤 고쳤거나 손으로 넣은 꾸러미는 그것만 그 자리에 남기고, Python 가상 환경은 그런 것이 있으면 통째로 남깁니다. 설치와 거의 동시에(2초 안에) 고친 것과 같은 판 번호로 통째로 바꿔 넣은 꾸러미는 가려내지 못할 수 있으니, 꾸러미를 고쳤다면 패치 파일로도 남겨 두세요.
- 레포 복사본: 파일이 모두 git에 든 그대로이고, 그 복사본이 아는 모든 커밋과 태그를 지우기 직전에 원격에서 다시 받을 수 있을 때. 임시 보관(stash)이나 git이 무시하는 파일(꾸러미는 빼고), `.git`에만 있는 것이 하나라도 있으면 남깁니다.

원격에는 먼저 로그인 없이 묻고, 로그인이 필요한 곳에만 git이 평소처럼 사용자의 로그인으로 묻습니다. 저장된 로그인은 읽기만 하고 바꾸지 않습니다. 이 컴퓨터나 사설망에 있는 원격은 치지 않고, 답이 없으면 남긴 뒤 다음에 Royal을 켤 때 다시 봅니다(끝난 지 2주까지).

스크립트, 결과 파일, 올리지 않은 작업이 있는 레포는 그 자리에 남고, 무엇이 왜 남았는지는 카드에 보입니다. 돌고 있는 프로그램은 멈추지 않고, 그것이 쓰는 것은 남깁니다. 지운 레포 복사본의 주소와 커밋은 앱 자료 폴더의 `cleaned/b<번호>.txt`에 적어 두니, 필요하면 다시 받습니다. 지울 것은 먼저 그 폴더 안의 `.royal-aside`로 옮겨 마지막으로 한 번 더 봅니다. 그 사이에 누가 쓰기 시작했거나 바뀐 것은 제자리로 돌려놓고, 도중에 끊기면 다음에 켤 때 돌려놓습니다. 지우지 않고 보기만 하려면 이렇게 합니다.

```
node dist/core/clean.js ~/.royal/boards/b1 --dry
```

### 로그인

Royal은 로그인 상태를 스스로 봅니다. 앱을 켤 때, 하루 인사가 뜰 때, 판이 열릴 때(1분에 한 번까지이고 판은 기다리지 않습니다), 판이 부른 도구가 실패했을 때입니다. 풀린 것은 맨 위 로그인 단추에 숫자로 보이고, '모두 로그인'을 한 번 누르면 스스로 로그인하는 것은 모두 뒤에서 돕니다. 앞에 뜨는 것은 브라우저의 승인 화면뿐입니다. 되지 않거나 2분이 지나도 끝나지 않으면 그 터미널 탭이 올라옵니다. GitHub는 복사할 코드를 보여 주므로 처음부터 탭이 보입니다.

이 컴퓨터의 프로그램으로 뜨는 MCP 도구는 로그인이 풀려도 연결된 것처럼 보입니다. 그래서 Royal은 에이전트가 이미 띄우는 그 프로그램에 `--help`를 한 번 물어, `login`과 `whoami`가 둘 다 있으면 그 둘로 확인하고 로그인합니다. 스스로 돌리는 것은 확인뿐이고(끝 코드만 읽고 찍는 글은 버립니다), 로그인은 누를 때만 돕니다. 도구 줄의 '설정'에서 명령을 바꾸거나, 둘 다 비워 저장해 쓰지 않을 수 있습니다. 명령이 없는 도구는 마지막 판이 본 상태와 그때를 보여 줍니다.

### 슬랙에서 Iris 부르기(선택)

슬랙 글타래에 `@iris`를 달면 Royal이 그 글타래를 읽어 Iris에게 넘기고, Iris가 판을 엽니다. 태그와 함께 쓴 문장이 요청이고, 글타래의 나머지는 남이 쓴 자료로 표시해 넘깁니다. 슬랙에는 아무것도 쓰지 않습니다.

1. api.slack.com/apps에서 Create New App → Paste a manifest를 고르고 [docs/slack-app.yaml](docs/slack-app.yaml)을 붙여 앱을 만들고 워크스페이스에 설치합니다. 권한은 모두 읽기입니다.
2. Basic Information에서 `connections:write` 권한의 앱 수준 토큰(xapp-)을 만들고, 설치하면 나오는 봇 토큰(xoxb-)을 복사합니다.
3. Royal의 로그인 → 슬랙 → 설정에 토큰 둘과 내 멤버 ID를 넣습니다. 토큰은 macOS 키체인으로 암호화해 두고, 내 태그만 받습니다.
4. 부를 채널에 봇을 초대합니다(`/invite @iris`). 공개든 비공개든 초대한 채널이면 어디서나 받고, Royal에 채널을 적지 않습니다.

2026-12-25 전에 만든 앱은 권한 셋(`groups:history` · `channels:read` · `groups:read`)이 없습니다. 공개 채널은 그대로 되고, 비공개 채널과 채널 이름은 그 셋을 더해 다시 설치하면 됩니다. 무엇이 없는지는 슬랙 설정 창에 보입니다.

Royal이 꺼져 있던 동안의 태그는 받지 못합니다. 다시 달면 됩니다.

### 같은 물음을 다시 풀려 보기(선택)

답을 아는 물음을 조건 하나만 바꿔 에이전트에게 다시 풀게 하고, 걸린 시간과 읽은 양을 견줍니다. 바꿀 수 있는 것은 지도(있이, 없이), 모델, 판 지시문 한 줄입니다. 에이전트는 고정한 커밋의 레포 사본을 읽기만 합니다. 채점은 사람이 합니다.

```
node dist/core/rerun.js --change map --times 2
```

이대로는 무엇을 몇 번 돌리고 얼마까지 쓸 수 있는지만 말합니다. `--go`를 더하면 돌리고, 그만큼 에이전트 사용량이 듭니다. 물음과 답은 Royal 자료 폴더의 `problems/problems.json`에 둡니다. 모양은 [src/core/rerun/problems.ts](src/core/rerun/problems.ts) 머리에 있습니다.

## 라이선스

[MIT](LICENSE)

---

## English

Royal is a desktop app for handing work to several AI agent sessions while a person makes the decisions, one button at each stage. It is a personal project and still early.

### Why

Working with many agent sessions at once kept running into the same problems.

- Each session asks on its own, so decisions pile up all at once.
- How the system is laid out and what was decided last time get looked up again for every piece of work.
- Rules that exist only as text get dropped as a session grows long.

Royal turns the hand-kept status table, messages between sessions and checklists into one app.

### What it aims for

- **People decide, the app prepares.** Work is split into stages (Preflop → Flop → Turn → River → Showdown), and the app asks only as much as the work's importance calls for. It shows a recommendation with its reasons, and the person answers with a button (Call · Raise · Check · Fold). It does not decide for you.
- **The app holds the memory.** It gathers a project's facts (the SSOT) from repositories and documents, so an agent can use them without searching again.
- **The program keeps the rules.** Rules such as the order of stages live in code and buttons, not in an AI's memory.
- **Agents are parts.** The app sits above the agent, and agents can be swapped. Claude Code comes first. The app only runs the agent you have installed, and it does not take or store the agent's login.
- **Not tied to one kind of work.** Its author uses it for infrastructure work, and it is built so anyone can fit it to their own project.
- **Measure before adding.** Whether a part such as the map earns its place is checked by asking the same questions again with and without it, and by counting numbers while the app is in use. Rules and parts that do not earn it are cut.

The principles in full are in Korean: [product](docs/PRODUCT.md), [design](docs/DESIGN.md), [security](docs/SECURITY.md).

### What works now

Handing work over

- Registering an agent, sessions, a terminal (a shell tab of your own, and one for each board)
- A window for talking with Iris, the lead AI. A side task that comes up in a board goes to Iris, and waits for your answer under that board in the list on the left, also after a restart. The conversation is a new one each day (it turns at four in the morning), and Royal begins it with how things stand: the open boards, those that wait for you, and the side tasks waiting for your answer.
- Boards: one agent session per piece of work, with stages and buttons. Each board gets a folder of its own, and a board that has grown long goes on in a new session.
- Large work with several parts, each put in place on its own, goes in steps: a Call settles the list the board offers, each step goes through the stages once, and the card shows which one the board is in.
- Calling Iris from a Slack thread to open a board (optional)
- A board that waits for a step of your own (a merge, an approval) comes to you with one sound. So does one that waits for someone else's (a teammate's review), with the words to send them on its card, ready to copy. It watches meanwhile, and goes on by itself once the step is done.
- Schedules (예약): a request you wrote once opens as a new board every day, on weekdays, each week, or once on a date. You write, turn off and delete them under 예약 in the list on the left, or ask Iris in words: then one is set only after you confirm it. Work that only reads goes on to its result; before anything would change, the board stops and asks. They open while the app is open and the computer awake; of the times missed only the latest is made up for, and none opens while the board before is not over.
- The day's end: the boards waiting at Showdown that you pick end with one press, and idle sessions close. The next day's greeting opens the boards that were open, each in its place.
- When a board ends, its folder is cleaned: the folder for trials goes whole, from the rest only what can be had again goes (installed packages, copies of repositories that are whole on their remote), and what Royal is not sure of stays.

Memory

- Finding the repositories on this computer, and AI-written descriptions for each. AWS accounts are only read.
- The map (in testing): built by reading how repositories connect. Every line keeps its evidence (file and line) and the day it was checked.
- Boards and Iris ask the map before they work. A word is looked for in item names, the names lines point to, file paths and evidence lines. A word the map does not have is searched for, as written, in the files of the repositories Royal holds, and the answer names the repositories that write it. What the lines say is never taken in.

Measuring

- The week's numbers: how often you corrected a board, how long a reply and a whole board took, how often you answered a board, how much one call to the model read, and changes taken back
- Asking the same questions again with one thing changed (optional)

It changes often. The interface is in Korean only, and it has been used only on macOS.

### Run

You need Node.js and Claude Code installed.

```
npm install
npm start
```

The first start takes a moment while Electron downloads. `npm install` may warn about install scripts, and the app still runs without them.

#### Keep it as an app on this Mac

```
npm run package
tools/install-local.sh
```

`npm run package` makes Royal.app in `out/`, and `tools/install-local.sh` puts it in `~/Applications` and opens it. It backs up the app's data first and keeps the one before as Royal.prev.app (`--rollback` puts it back). The app too backs its data up once a day, into `backups` in its data folder, and keeps the newest two, one for each of the past seven days, and any that holds the record of a board you have deleted since. It is not signed, so use it on the Mac that built it.

#### Board folders

When a board opens, Royal makes a folder for it under `~/.royal/boards` and gives it to the agent, which keeps copies of repositories and test results there instead of in the work folder. Change the place in the login list (판 폴더 자리).

What is made only to try something out (copies to change, what stands in for a remote, packages, caches, logs) goes in the folder for trials (`trial`) in it. When the board ends that goes, whatever is in it and without a question, so what is to last goes outside it. Two things are seen to.

- Where something outside it leans on a repository in it (a worktree of it, a copy that borrows its objects or has it as its remote), the git folder of that repository stays, and the card says so. What leans on it from another board's folder is not known.
- Commits that are on no remote are first written as git bundle files to `cleaned/b<number>-commits` in the app's data folder (up to 20 MB a copy, 200 MB in all). What could not be saved is named in `not-kept.txt` there, and on the card. Not saved: changes not committed, and the commits of a copy with no remote, or with a trial's stand-in for one only. To have them again, clone that repository anew; in it, `git bundle list-heads <file>` names what is there, and `git fetch <file> <name>:rescued` takes one out.

While something in it is in use, a disk is mounted in it, or there is no room to save its commits, Royal looks again every hour, and a day after the board's end it goes all the same. The card says how many things have been there for over a day, and the next day's greeting says so when the disk lost more than 20 GB since the day before.

From the rest of the folder, the board's end (at Showdown, or by Fold) deletes only what can be had again.

- What was installed or downloaded: `node_modules` with its `package.json` and lock file beside it, Python virtual environments with the list of what they need beside them, the download caches of npm, Yarn and pnpm, `__pycache__`, and `.terraform/providers`. A package changed after the install, or put in by hand, stays where it is while the others go; a Python environment with such a thing in it stays whole. A change made in the same breath as the install (within two seconds), and one's own copy put in whole under the same version number, may not be told from what was installed, so keep a change to a package as a patch file too.
- Copies of repositories, when every file is as git keeps it and every commit and tag the copy knows of can be had again from its remote just before it goes. One with a stash, a file git ignores (besides packages) or anything that is in its `.git` alone stays.

The remote is asked without a login first; only where it wants one, git asks with yours, as it always does. A saved login is only read, never changed. A remote on this computer or on a private network does not count, and one that does not answer keeps the copy; Royal looks again at the next start, for two weeks after the board's end.

Scripts, results and repositories with work not pushed stay where they are, and the card says what stayed and why. No program is stopped, and what one uses stays. The address and commit of each copy that went are written to `cleaned/b<number>.txt` in the app's data folder, to have it again. What is to go is first moved to `.royal-aside` in the folder and looked at once more: what someone has come to use, or what has changed, goes back to its place, and so does all of it at the next start if Royal was cut off. To see what would go without deleting anything:

```
node dist/core/clean.js ~/.royal/boards/b1 --dry
```

#### Signing in

Royal looks at the sign-ins by itself: when it starts, when the day's greeting comes, when a board opens (at most once a minute, and the board does not wait for it), and when a board's call to a tool fails. What is signed out counts on the Login button. 모두 로그인 signs in with one press, behind, all that has a sign-in of its own: only the browser's page to approve comes up. (A tool that only the agent's own MCP menu signs in has its button on its row.) A sign-in that does not work, or has not ended in two minutes, brings up its terminal tab. GitHub's is up from the start, since it gives a code to copy.

The list has each MCP tool you chose. A tool started as a local program can look connected while it is signed out, because it signs in with its own command, not through MCP. Royal asks that program, the one your agent already starts for the tool, for its `--help` once, and again when it was updated. When the help lists both `login` and `whoami`, Royal tells by `whoami` whether the tool is signed in, and signs it in with `login`. By itself it runs only the check, reads its exit code and drops what it prints; the sign-in runs when you press for it. Both show on the tool's row. A new installation finds them once a board has started the tool.

Press 설정 beside a tool to see its commands, to write your own, or to have none used (save both empty). Yours come first. Do so for a tool whose `whoami` does not tell by its exit code, or whose server is given its key in the agent's settings and needs no sign-in.

- 확인 명령 (check): exits with 0 when the tool is signed in, for example `mytool whoami`.
- 로그인 명령 (sign in): for example `mytool login`. With this one alone Royal cannot tell whether the tool is signed in, so its 로그인 button is always there.

They stay in the app's data on this computer, and one with a key or a token written in it is refused. The check also runs when you save it, when you open the list (within a minute, only for a tool that was signed out) or press 다시 확인, and after a sign-in; never on a timer. A check that fails as well when the network or the tool's server is down shows the tool as signed out then. To tell the two apart, let it look for the tool's own words: `! mytool whoami 2>&1 | grep -q 'not signed in'`.

A tool with no such commands, such as one reached over HTTP, is shown as the last board's conversation found it, with when: signed in, signed out, or 연결 안 됨 (not connected), which does not count on the button, since a network that was down for a moment looks the same. Royal does not start such a tool to ask: some have the computer ask for your password each time they start.

#### Calling Iris from Slack (optional)

Tag `@iris` in a Slack thread, and Royal reads the thread and hands it to Iris, who opens a board. The words that come with the tag are the request; the rest of the thread goes along marked as material other people wrote. Royal writes nothing to Slack.

1. At api.slack.com/apps, choose Create New App, then Paste a manifest, and paste [docs/slack-app.yaml](docs/slack-app.yaml); install the app to your workspace. Every scope only reads.
2. Under Basic Information, make an app-level token (xapp-) with `connections:write`, and copy the bot token (xoxb-) the install gives.
3. In Royal, open Login, then Slack's settings, and enter the two tokens and your member ID. The tokens are kept encrypted with the macOS keychain, and only your own tags are taken.
4. Invite the bot to a channel (`/invite @iris`). It takes your tags in every channel it was invited to, public or private; no channel is set in Royal.

An app made before 2026-12-25 lacks three scopes (`groups:history`, `channels:read`, `groups:read`). Public channels work as they are; add the three and install the app again for private channels and for channel names. Slack's settings in Royal show what is missing.

Tags made while Royal was closed are not caught up; tag again.

#### Asking the same questions again (optional)

Has an agent answer questions whose answers you know, twice over with one thing changed, and compares how long it took and how much was read. What may change: the map (with, without), the model, or one line of a board's instructions. The agent only reads copies of the repositories at a fixed commit. You do the grading.

```
node dist/core/rerun.js --change map --times 2
```

As it is, this only says what it would run and the most it may cost. With `--go` it runs, and uses that much of your agent's plan. The questions and answers go in `problems/problems.json` in Royal's data folder; [src/core/rerun/problems.ts](src/core/rerun/problems.ts) begins with their shape.

### License

[MIT](LICENSE)
