import { test, expect, onboard, send, taskByPrompt, openWorkTab, openSettings, SURFACE } from './fixtures.mjs';
import { waitForState } from '../../tests/e2e/hub-process.mjs';
import { say, call } from '../../tests/e2e/scenarios.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';

// The legacy Inspector -> "Trợ lý" form was intentionally removed.
// Background agents are now ordinary conversations, dispatched from chat,
// with independent task state, a shared background panel and Git selection.
test('Background tasks supports new chats, Git choices, attachment previews and independent task history', async ({page,app},testInfo)=>{
  app.mock.define('background-workspace',()=>say('Hoàn thành yêu cầu trong cuộc trò chuyện riêng.'));
  app.mock.setScenario('background-workspace');
  await onboard(page,app);
  await page.setViewportSize({width:1280,height:900});
  // Background tasks are the "Tác nhân" tab of the work panel, next to progress, changes, files, terminal and activity.
  await expect(page.getByRole('tab',{name:'Tiến độ',exact:true})).toHaveAttribute('aria-selected','true');
  await openWorkTab(page,'Tác nhân');
  await expect(page.getByText('Chưa có công việc nền.',{exact:false})).toBeVisible();

  const workspaceButton=page.locator('button[title^="Thư mục:"]');
  await expect(workspaceButton).toHaveCSS('background-color',SURFACE.dark);
  await page.getByRole('button',{name:'Chuyển theme sáng / tối',exact:true}).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme','light');
  await expect(workspaceButton).toHaveCSS('background-color',SURFACE.light);

  // Users can choose the source branch directly, no terminal command needed.
  const picker=page.getByRole('button',{name:'Chọn nhánh Git và worktree'});
  await expect(picker).toBeVisible();
  await picker.click();
  await expect(page.getByLabel('Nhánh nguồn Git')).toBeVisible();
  await expect(page.getByLabel('Nhánh nguồn Git')).toContainText('HEAD hiện tại');
  await picker.click();

  // A pasted screenshot must appear as a removable attachment; never start an
  // AI model request merely from pasting a file in the editor.
  const before=app.mock.state.requests.length;
  await page.locator('textarea').evaluate(el=>{
    const transfer=new DataTransfer();
    transfer.items.add(new File([new Uint8Array([137,80,78,71])],'screen.png',{type:'image/png'}));
    el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:transfer,bubbles:true,cancelable:true}));
  });
  await expect(page.getByLabel('Tệp đính kèm').getByText('screen.png')).toBeVisible();
  expect(app.mock.state.requests.length).toBe(before);
  await page.getByRole('button',{name:'Bỏ screen.png'}).click();
  await expect(page.getByText('screen.png')).toHaveCount(0);

  const prompt1='Please inspect the workspace.';
  await send(page,prompt1);
  const first=await taskByPrompt(app,prompt1);
  await waitForState(app.hub,first.id,'completed');
  await expect(page.getByText('Hoàn thành yêu cầu trong cuộc trò chuyện riêng.')).toBeVisible();
  await expect(page.getByText(prompt1,{exact:false}).first()).toBeVisible();

  // New chat is allowed even while an older chat stays in the sidebar;
  // completed sessions remain separate and can be navigated independently.
  await page.getByRole('button',{name:'Hội thoại mới',exact:true}).click();
  await expect(page.locator('textarea')).toHaveValue('');
  const prompt2='Please summarize the repository.';
  await send(page,prompt2);
  const second=await taskByPrompt(app,prompt2);
  await waitForState(app.hub,second.id,'completed');
  expect(second.id).not.toBe(first.id);
  expect((await app.hub.state()).agent.tasks).toHaveLength(2);
  const panel=page.getByText('2 tác vụ',{exact:false});
  await expect(page.getByTestId('background-task')).toHaveCount(2);
  await expect(panel).toBeVisible();
  // The second workspace is a distinct folder with its own chat list.
  // Running a task there must never redirect the original Hub manager.
  const other=path.join(app.scratch,'second-workspace');
  await fs.mkdir(other,{recursive:true});
  await fs.writeFile(path.join(other,'README.md'),'# Second workspace\n');
  await app.hub.post('/api/workspaces/add',{path:other});
  await expect(page.getByRole('button',{name:'second-workspace',exact:true})).toBeVisible();
  // The Hub's answer to the activation is held back, as a slow runner holds it: in CI run 44813034061 it came 117 ms after the click and the
  // message went at 104 ms, and the task started in the primary folder. The click, "Hội thoại mới" and the message all come before the answer
  // here, every time, and the task must still start in the folder the owner chose.
  const activation='**/api/workspaces/activate';
  let answered=false,startedFirst=null;
  await page.route(activation,async route=>{await new Promise(resolve=>setTimeout(resolve,1500));answered=true;await route.continue();});
  const noteStart=request=>{if(new URL(request.url()).pathname==='/api/tasks/start'&&startedFirst===null)startedFirst=!answered;};
  page.on('request',noteStart);
  const activated=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/workspaces/activate');
  await page.getByRole('button',{name:'second-workspace',exact:true}).click();
  await page.getByRole('button',{name:'Hội thoại mới',exact:true}).click();
  const thirdPrompt='Summarize another workspace independently.';
  await send(page,thirdPrompt);
  const third=await taskByPrompt(app,thirdPrompt);
  await waitForState(app.hub,third.id,'completed');
  await activated;
  page.off('request',noteStart);
  await page.unroute(activation);
  expect(startedFirst,'the message went before the Hub answered the activation').toBe(true);
  expect(third.workspacePath).toBe(await fs.realpath(other));
  expect((await app.hub.state()).workspace.path).toBe(app.project);
  await expect(page.getByTestId('background-task')).toHaveCount(3);
  await expect(page.getByTestId('background-workspace')).toHaveCount(2);
  await expect(page.getByTestId('background-conversation')).toHaveCount(3);
  await expect(page.getByTestId('background-task').filter({hasText:thirdPrompt}))
    .toHaveAttribute('data-workspace',await fs.realpath(other));

  // Workspace removal archives its association. No host directory, source file
  // or conversation record is removed; re-adding restores the task links.
  await page.getByRole('button',{name:'Gỡ workspace second-workspace'}).click();
  await page.getByRole('alertdialog').getByRole('button',{name:'Gỡ workspace',exact:true}).click();
  await expect(page.getByRole('button',{name:'second-workspace',exact:true})).toHaveCount(0);
  await expect(page.getByTestId('background-task')).toHaveCount(2);
  expect((await fs.stat(path.join(other,'README.md'))).isFile()).toBe(true);
  const detached=await app.hub.get('/api/workspaces');
  const detachedPath=await fs.realpath(other);
  expect(detached.json.items.some(w=>w.path===detachedPath)).toBe(false);
  expect((await app.hub.task(third.id)).id).toBe(third.id);
  const blocked=await app.hub.request('POST','/api/tasks/continue',{
    id:third.id,prompt:'Should not resume after workspace detachment',
  });
  expect(blocked.status).toBe(403);

  await app.hub.post('/api/workspaces/add',{path:other});
  await expect(page.getByRole('button',{name:'second-workspace',exact:true})).toBeVisible();
  await expect(page.getByTestId('background-task')).toHaveCount(3);

  // Each workspace shows an always-visible conversation delete control. Its
  // target and all its subagent records are removed from ChatMCP only.
  await page.getByRole('button',{name:'Xóa hội thoại: '+prompt1}).click();
  await page.getByRole('alertdialog').getByRole('button',{name:'Xóa hội thoại',exact:true}).click();
  await expect(page.getByRole('button',{name:'Xóa hội thoại: '+prompt1})).toHaveCount(0);
  await expect(page.getByTestId('background-task')).toHaveCount(2);
  expect((await app.hub.get('/api/tasks/'+encodeURIComponent(first.id))).status).toBe(404);
  expect((await fs.stat(path.join(app.project,'README.md'))).isFile()).toBe(true);
  await page.screenshot({path:testInfo.outputPath('background-tasks-light-1280.png'),fullPage:true});
});

test('a folder added with the sidebar\'s + is the chosen one past the next polls, and the next task runs in it', async ({page,app})=>{
  app.mock.define('added-workspace',()=>say('Đã làm trong thư mục vừa thêm.'));
  app.mock.setScenario('added-workspace');
  await onboard(page,app);
  const added=path.join(app.scratch,'added-workspace');
  await fs.mkdir(added,{recursive:true});
  await fs.writeFile(path.join(added,'README.md'),'# Added workspace\n');
  // The folder dialog is the system's own window; the page is given its answer.
  await page.route('**/api/workspace/browse',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({path:added})}));
  await page.locator('aside').getByRole('button',{name:'Thêm workspace',exact:true}).click();
  const row=page.locator('aside').getByRole('button',{name:'added-workspace',exact:true});
  // The sidebar puts a choice that is not in its cached list back to the cached active folder; the cache was older than the folder, so the
  // folder just added used to be put back to the old one at once, for good, while the Hub had it active.
  await expect(row).toHaveAttribute('aria-pressed','true');
  const polled=()=>page.waitForResponse(response=>new URL(response.url()).pathname==='/api/state');
  await polled();
  await polled();
  await expect(row).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('button[title^="Thư mục:"]')).toContainText('added-workspace');
  const prompt='Work in the folder that was just added.';
  await send(page,prompt);
  const task=await taskByPrompt(app,prompt);
  await waitForState(app.hub,task.id,'completed');
  expect(task.workspacePath).toBe(await fs.realpath(added));
  expect((await app.hub.state()).workspaces.activePath).toBe(await fs.realpath(added));
});


test('model-created workflow appears live in chat and Background Tasks with real phase agents', async ({page,app})=>{
  let reviewerStarts=0,verifierStarts=0;
  app.mock.define('phased-review',async ctx=>{
    if(ctx.prompt.includes('Workflow E2E:')){
      if(ctx.turn===0){
        if(!ctx.tools.includes('spawn_workflow'))throw new Error('Model did not receive spawn_workflow');
        return call('spawn_workflow',{
          name:'Independent review + verification',
          phases:[
            {name:'Review',agents:[
              {role:'Security',goal:'Workflow Reviewer One: inspect security evidence'},
              {role:'Correctness',goal:'Workflow Reviewer Two: inspect correctness evidence'},
            ]},
            {name:'Verify',agents:[{role:'Independent verifier',
              goal:'Workflow Verifier: validate both independent review findings'}]},
          ],
        });
      }
      return say('Đã giao workflow chạy nền. Báo cáo sẽ được kiểm chứng sau khi các subagent hoàn thành.');
    }
    if(ctx.prompt.includes('Workflow Reviewer')){
      reviewerStarts++;
      await new Promise(r=>setTimeout(r,900));
      return say('Reviewer finished with a concrete finding; no code was merged.');
    }
    if(ctx.prompt.includes('Workflow Verifier')){
      verifierStarts++;
      return say('Verifier cross-checked the earlier findings independently.');
    }
    return say('Worker reported a result.');
  });
  app.mock.setScenario('phased-review');
  await onboard(page,app);
  await page.setViewportSize({width:1280,height:900});
  await openWorkTab(page,'Tác nhân');
  const prompt='Workflow E2E: use two independent reviewers and one verifying agent.';
  await send(page,prompt);
  const parent=await taskByPrompt(app,prompt);
  await expect(page.getByTestId('chat-workflow')).toBeVisible();
  await expect(page.getByTestId('chat-workflow').getByTestId('workflow-phase')).toHaveCount(2);
  await expect(page.getByTestId('chat-workflow').getByText('Independent review + verification')).toBeVisible();
  await expect(page.getByTestId('background-workflow')).toHaveCount(1);
  const first=await app.hub.get('/api/background-tasks');
  expect(first.ok).toBe(true);
  expect(first.json.workflows).toHaveLength(1);
  const workflow=first.json.workflows[0];
  expect(workflow.conversationId).toBe(parent.id);
  expect(workflow.phases[0].agents).toHaveLength(2);
  expect(workflow.phases[1].agents).toHaveLength(1);
  expect(workflow.phases[1].dependsOn).toEqual([workflow.phases[0].id]);
  await waitForState(app.hub,parent.id,'completed');
  // Workflows remain observable AFTER the parent chat turn completes.
  await expect(page.getByTestId('chat-workflow')).toBeVisible();
  await expect.poll(async()=>{
    // The test runs in Review mode. Worktree writes must NOT bypass the real
    // Permission Gate just because an automated workflow created the agents.
    // Grant each actual pending workspace-worktree request, like a user would.
    const hub=await app.hub.state();
    for(const approval of hub.studio?.permissions?.pending||[]){
      if(approval.toolName==='local.worktrees_create'){
        await app.hub.post('/api/studio/permissions/decide',{id:approval.id,approved:true});
      }
    }
    const response=await app.hub.get('/api/background-tasks');
    return response.json.workflows?.[0]?.status;
  },{timeout:90000,intervals:[250,500,1000]}).toBe('completed');
  expect(reviewerStarts).toBe(2);
  expect(verifierStarts).toBe(1);
  const final=(await app.hub.get('/api/background-tasks')).json.workflows[0];
  expect(final.completed).toBe(3);
  expect(final.phases.every(p=>p.status==='completed')).toBe(true);
  await expect(page.getByTestId('chat-workflow').getByText('3/3 completed')).toBeVisible();
  await expect(page.getByTestId('background-workflow')).toHaveCount(1);
  await expect(page.getByTestId('background-workflow').getByText('Review',{exact:true})).toBeVisible();
  await expect(page.getByTestId('background-workflow').getByText('Verify',{exact:true})).toBeVisible();
});


test('ChatGPT Web mode can be selected and safely paired from Settings', async ({page,app})=>{
  await onboard(page,app);
  await openSettings(page,'Kênh agent');
  const card=page.getByTestId('agent-transport-settings');
  await expect(card).toBeVisible();
  await expect(card.getByRole('button',{name:'Kênh agent: Model API'})).toHaveAttribute('aria-pressed','true');
  await card.getByRole('button',{name:'Kênh agent: ChatGPT Web'}).click();
  await expect.poll(async()=>(await app.hub.state()).agent.mode).toBe('chatgpt-web');
  await expect(card.getByText('Chưa ghép DatGold Hub Companion')).toBeVisible();
  await card.getByRole('button',{name:'Tạo mã ghép 5 phút'}).click();
  await expect(card.getByTestId('chatgpt-pair-code')).toHaveText(/^\d{8}$/);
  await expect(page.getByTestId('chatgpt-web-mode-banner')).toBeVisible();
  // Mode and pairing never expose the saved model provider's secret key.
  expect((await app.hub.state()).ai.model).toBe('mock-coder');
  await card.getByRole('button',{name:'Kênh agent: Model API'}).click();
  await expect.poll(async()=>(await app.hub.state()).agent.mode).toBe('api');
  await expect(page.getByTestId('chatgpt-web-mode-banner')).toHaveCount(0);
});


test('ChatGPT Web settings expose standalone Browser Companion download and manual installation instructions',async({page,app})=>{
  app.mock.define('extension-links',()=>say('Ready'));
  app.mock.setScenario('extension-links');
  await onboard(page,app);
  await openSettings(page,'Kênh agent');
  const download=page.getByRole('link',{name:'Tải Browser Companion ZIP từ GitHub Releases'});
  await expect(download).toBeVisible();
  await expect(download).toHaveAttribute('href',
    'https://github.com/pddczpl/DatGold-CodingAgent/releases/latest/download/DatGold-Browser-Companion.zip');
  await expect(page.getByText('Load unpacked',{exact:false})).toBeVisible();
  await expect(page.getByText('thư mục đã giải nén có manifest.json',{exact:false})).toBeVisible();
});
