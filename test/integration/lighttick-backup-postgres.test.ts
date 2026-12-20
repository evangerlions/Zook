import {createHash} from 'node:crypto';import test from 'node:test';import assert from 'node:assert/strict';import {Pool} from 'pg';import {runPostgresMigrations} from '../../src/infrastructure/database/postgres/migrate.ts';import {PostgresLightTickRepository} from '../../src/infrastructure/database/postgres/postgres-lighttick-repository.ts';import {LightTickTaskService} from '../../src/modules/lighttick/lighttick-task.service.ts';import {LightTickProgressiveService} from '../../src/modules/lighttick/lighttick-progressive.service.ts';import {AccountBackupService} from '../../src/modules/lighttick/backup/account-backup.service.ts';
const dsn=process.env.LIGHTTICK_TEST_DATABASE_URL;if(!dsn||new URL(dsn).hostname!=='127.0.0.1'||!new URL(dsn).pathname.startsWith('/grow_web_u1_backup_'))throw Error('Dedicated localhost backup DB required');
test('whole account export/preflight/replace is atomic, owner-bound, stale-safe and exactly recoverable',async()=>{await runPostgresMigrations({connectionString:dsn,log:()=>{}});const pool=new Pool({connectionString:dsn}),r=new PostgresLightTickRepository(pool),o={appId:'lighttick',userId:'user_alice'};try{await r.deleteOwnerData(o);const taskService=new LightTickTaskService(r);const starter=await new LightTickProgressiveService(r,taskService).createStarter(o,{wish:'备份的首个行动',timezone:'Asia/Shanghai'});const s=new AccountBackupService(r,['test-signing-secret-that-is-long-enough']),auth=async()=>{};const exported=await s.export(o,'backup-original-export',auth);const archive=await s.download(o,exported.id);assert.equal(archive.format,'lighttick-account-v1');await taskService.command(o,starter.recommended.id,1,{action:'start'});const before=await r.getTask(o,starter.recommended.id);const p=await s.preview(o,'backup-original-preview',archive,auth,auth);assert.equal(p.changed,true);assert.deepEqual(await r.getTask(o,starter.recommended.id),before);const body={preview_id:p.id,mode:'replace',confirmed:true};const results=await Promise.all([s.restore(o,'backup-original-restore',body,auth,auth),s.restore(o,'backup-original-restore',body,auth,auth)]);assert.deepEqual(results[0],results[1]);const restored=(await r.getTask(o,starter.recommended.id))!;assert.equal(restored.status,'pending');assert.ok(restored.version>before!.version);assert.ok(results[0].rollback_id);assert.deepEqual(await new AccountBackupService(new PostgresLightTickRepository(pool),['test-signing-secret-that-is-long-enough']).restore(o,'backup-original-restore',body,auth,auth),results[0]);await assert.rejects(s.preview({...o,userId:'user_bob'},'foreign-preview',archive,auth,auth));await assert.rejects(s.preview(o,'tampered-preview',{...archive,tables:{...archive.tables,goals:[]}},auth,auth));const p2=await s.preview(o,'next-preview-original',archive,auth,auth);await taskService.command(o,restored.id,restored.version,{action:'start'});await assert.rejects(s.restore(o,'stale-restore-original',{...body,preview_id:p2.id},auth,auth),{statusCode:409});assert.equal((await r.getTask(o,restored.id))!.status,'in_progress');assert.equal((await r.listExecutionEvents(o)).filter(e=>e.eventType==='task_complete').length,0);}finally{await r.deleteOwnerData(o);await pool.end();}});
test('private course text, feedback history, record history and file sources restore together; failed restore rolls everything back',async()=>{const pool=new Pool({connectionString:dsn}),r=new PostgresLightTickRepository(pool),o={appId:'lighttick',userId:'user_alice'},now=new Date().toISOString(),v='a'.repeat(64),auth=async()=>{};try{await r.deleteOwnerData(o);await r.saveLearningAuthority({...o,module:'learning',phase:'zook',epoch:1,revision:1,readingEnabled:true,privateEnabled:true,manifestHash:null,sourceBinding:null,updatedAt:now},0);await r.saveLearningCollection({...o,id:'collection-backup',title:'完整课程',description:'',revision:1,archived:false,updatedAt:now},0);await r.saveNativeLesson({...o,id:'lesson-backup',collectionId:'collection-backup',number:1,title:'第一课',revision:1,publishedVersion:v,archived:false,updatedAt:now},0);await r.insertLessonPublication({...o,lessonId:'lesson-backup',contentVersion:v,content:'不可丢失的课程正文',references:'原始来源',sourceUrl:'',createdAt:now});const privateState={...o,lessonId:'lesson-backup',contentVersion:v,revision:1,notesRevision:1,positionRevision:1,completionRevision:0,notes:'原笔记',answers:[],position:8,completed:false,completedAt:null,updatedAt:now};await r.saveNativePrivateState(privateState,0);await r.appendLearningHistory({...o,id:'history-backup',lessonId:'lesson-backup',contentVersion:v,component:'notes',revision:1,state:privateState,createdAt:now});const {LightTickRecordService}=await import('../../src/modules/lighttick/lighttick-record.service.ts');const records=new LightTickRecordService(r);await records.mutate(o,'record-backup','save',{base_version:0,raw_text:'原记录',record_date:'2026-11-15',prompt_kind:'free',guided_answers:{},tags:[]},'record-before-backup');const sourceKey='files/lighttick/sources/source-original.txt';await pool.query('INSERT INTO zook_lighttick_learning_work VALUES($1,$2,$3,1,$4,NULL,$5,$6)',[o.appId,o.userId,'work-backup','succeeded',now,{id:'work-backup',revision:1,status:'succeeded',input:{sources:[{storage_key:sourceKey}]}}]);const texts=new Map([[sourceKey,'原始来源文件']]);const s=new AccountBackupService(r,['backup-file-test-key'],{read:async(_o,k)=>{if(!texts.has(k))throw Error('missing file');return texts.get(k)!;},restore:async(_o,_k,text)=>{texts.set('files/lighttick/sources/restored.txt',text);return 'files/lighttick/sources/restored.txt';}});const ex=await s.export(o,'complete-file-export',auth),archive=await s.download(o,ex.id);assert.equal(archive.files[0].content,'原始来源文件');await r.saveNativePrivateState({...privateState,revision:2,notesRevision:2,notes:'较新的笔记'},1);await records.mutate(o,'record-backup','save',{base_version:1,raw_text:'较新的记录',record_date:'2026-11-15',prompt_kind:'free',guided_answers:{},tags:[]},'record-after-backup');const p=await s.preview(o,'complete-file-preview',archive,auth,auth);const oldReplace=r.backups.replace.bind(r.backups);r.backups.replace=async(...args)=>{await oldReplace(...args);throw Error('synthetic failure before receipt');};await assert.rejects(s.restore(o,'complete-file-restore',{preview_id:p.id,mode:'replace',confirmed:true},auth,auth));assert.equal((await r.getNativePrivateState(o,'lesson-backup',v))!.notes,'较新的笔记');assert.equal((await records.get(o,'record-backup')).raw_text,'较新的记录');assert.equal(await r.getOperation(o,'backup:complete-file-restore'),undefined);r.backups.replace=oldReplace;await s.restore(o,'complete-file-restore',{preview_id:p.id,mode:'replace',confirmed:true},auth,auth);assert.equal((await r.getNativePrivateState(o,'lesson-backup',v))!.notes,'原笔记');assert.equal((await r.getLessonPublication(o,'lesson-backup',v))!.content,'不可丢失的课程正文');assert.equal((await records.get(o,'record-backup')).raw_text,'原记录');assert.equal((await records.versions(o,'record-backup')).items.length,1);assert.equal((await pool.query('SELECT payload FROM zook_lighttick_learning_work WHERE app_id=$1 AND user_id=$2',[o.appId,o.userId])).rows[0].payload.input.sources[0].storage_key,'files/lighttick/sources/restored.txt');}finally{await r.deleteOwnerData(o);await pool.end();}});
test('canonical HTTP API envelopes validate, sensitive body stays owner scoped, and core permits receipt recovery but no new restore',async()=>{const pool=new Pool({connectionString:dsn}),r=new PostgresLightTickRepository(pool),o={appId:'lighttick',userId:'user_alice'};try{await r.deleteOwnerData(o);const {createApplication}=await import('../support/create-test-application.ts');const {buildDefaultSeed}=await import('../../src/infrastructure/database/prisma/default-seed.ts');const {Ajv2020}=await import('ajv/dist/2020.js');const {default:addFormats}=await import('ajv-formats');const schemas=await import('../../src/generated/openapi/public-contracts.generated.ts');const seed=buildDefaultSeed(undefined,{includeLightTick:true});for(const userId of ['user_alice','user_bob'])seed.appUsers.push({id:'backup-api-'+userId,userId,appId:'lighttick',status:'ACTIVE',accountRegion:'CN',joinedAt:new Date().toISOString()});const app=await createApplication({seed,lighttickEnabled:true,lighttickRepository:r});await app.services.lighttickRuntime.progressive.createStarter(o,{wish:'API备份',timezone:'UTC'});const call=(method:string,path:string,body?:unknown,key='backup-api-original',user=o.userId)=>app.app.handle({method,path:'/api/v1/lighttick/backups'+path,body,headers:{authorization:'Bearer '+app.services.tokenService.issueAccessToken(user,'lighttick'),'x-app-id':'lighttick','idempotency-key':key}} as any);const ajv=new Ajv2020({strict:false});addFormats(ajv);const check=(kind:string,response:any)=>{assert.equal(response.statusCode,200,JSON.stringify(response.body));assert.equal(response.headers['Cache-Control'],'no-store');const v=ajv.compile((schemas as any)['LightTickBackup'+kind+'EnvelopeSchema']);assert.ok(v(JSON.parse(JSON.stringify(response.body))),JSON.stringify(v.errors));};const exported=await call('POST','/export',{});check('Export',exported);const read=await call('GET','/'+exported.body.data.id);check('Archive',read);assert.equal((await call('GET','/'+exported.body.data.id,undefined,'bob-read','user_bob')).statusCode,404);const preview=await call('POST','/preflight',read.body.data,'api-preview-original');check('Preview',preview);const body={preview_id:preview.body.data.id,mode:'replace',confirmed:true};const result=await call('POST','/restore',body,'api-restore-original');check('Restore',result);const config=JSON.parse((await app.services.appConfigService.getValue('lighttick','admin.delivery_config'))!);config.settings.runtimeScope='core';await app.services.appConfigService.setValue('lighttick','admin.delivery_config',JSON.stringify(config));assert.deepEqual((await call('POST','/restore',body,'api-restore-original')).body.data,result.body.data);assert.equal((await call('POST','/preflight',read.body.data,'core-new-preview')).statusCode,503);check('List',await call('GET',''));await call('DELETE','/'+preview.body.data.id);assert.deepEqual((await call('POST','/restore',body,'api-restore-original')).body.data,result.body.data);}finally{await r.deleteOwnerData(o);await pool.end();}});
test('quota changes, private revocation and absent source files block replacement without partial writes',async()=>{const pool=new Pool({connectionString:dsn}),r=new PostgresLightTickRepository(pool),o={appId:'lighttick',userId:'user_alice'},auth=async()=>{},now=new Date().toISOString();try{await r.deleteOwnerData(o);await pool.query('INSERT INTO zook_lighttick_content_documents(path,app_id,user_id,hash,size,storage,text,compression,tier,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',['content.md',o.appId,o.userId,createHash('sha256').update('原正文').digest('hex'),Buffer.byteLength('原正文'),'database','原正文','none','warm',now]);const s=new AccountBackupService(r,['quota-backup-key']);const ex=await s.export(o,'quota-export-original',auth),a=await s.download(o,ex.id);await pool.query('UPDATE zook_lighttick_content_documents SET text=$3,hash=$4 WHERE app_id=$1 AND user_id=$2',[o.appId,o.userId,'新正文',createHash('sha256').update('新正文').digest('hex')]);const p=await s.preview(o,'quota-preview-original',a,auth,auth),before=(await r.backups.list(o)).length;const original=r.getStorageUsage.bind(r);r.getStorageUsage=async()=>({...await original(o),totalUsed:501 * 1024 ** 2});await assert.rejects(s.restore(o,'quota-restore-original',{preview_id:p.id,mode:'replace',confirmed:true},auth,auth),{statusCode:402});assert.equal((await pool.query('SELECT text FROM zook_lighttick_content_documents WHERE app_id=$1 AND user_id=$2',[o.appId,o.userId])).rows[0].text,'新正文');assert.equal((await r.backups.list(o)).length,before);r.getStorageUsage=original;await r.saveLearningAuthority({...o,module:'learning',phase:'zook',epoch:1,revision:1,readingEnabled:true,privateEnabled:false,manifestHash:null,sourceBinding:null,updatedAt:now},0);await assert.rejects(s.download(o,ex.id),{statusCode:403});await pool.query('DELETE FROM zook_lighttick_learning_authorities WHERE app_id=$1 AND user_id=$2',[o.appId,o.userId]);await pool.query('INSERT INTO zook_lighttick_learning_work VALUES($1,$2,$3,1,$4,NULL,$5,$6)',[o.appId,o.userId,'missing-source-work','succeeded',now,{input:{storage_key:'files/lighttick/missing.txt'}}]);await assert.rejects(s.export(o,'missing-file-export',auth),{statusCode:409});assert.equal((await r.backups.list(o)).length,before);await pool.query('DELETE FROM zook_lighttick_learning_work WHERE app_id=$1 AND user_id=$2',[o.appId,o.userId]);await pool.query('UPDATE zook_lighttick_content_documents SET text=NULL,storage=$3 WHERE app_id=$1 AND user_id=$2',[o.appId,o.userId,'github']);await assert.rejects(s.export(o,'external-body-export',auth),{statusCode:409});}finally{await r.deleteOwnerData(o);await pool.end();}});
test('numeric columns and nested JSON decimals round-trip without JavaScript precision loss',async()=>{const pool=new Pool({connectionString:dsn}),r=new PostgresLightTickRepository(pool),o={appId:'lighttick',userId:'user_alice'},auth=async()=>{};try{await r.deleteOwnerData(o);const client=await pool.connect();try{await client.query('BEGIN');await client.query('SET CONSTRAINTS ALL DEFERRED');await client.query("INSERT INTO zook_lighttick_investment_accounts VALUES($1,$2,'precision-account',1,1,FALSE,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",[o.appId,o.userId]);await client.query("INSERT INTO zook_lighttick_investment_baselines VALUES($1,$2,'precision-account',1,'精度测试','CNY','2026-11-15',1234567890123.12345678)",[o.appId,o.userId]);await client.query('COMMIT');}finally{client.release();}const json='{"id":"precision-knowledge","revision":1,"custom_number":12345678901234567890.12345678901234567890}';await pool.query('INSERT INTO zook_lighttick_knowledge VALUES($1,$2,$3,1,$4::jsonb)',[o.appId,o.userId,'precision-knowledge',json]);const before=(await pool.query('SELECT payload->>\'custom_number\' AS n FROM zook_lighttick_knowledge WHERE app_id=$1 AND user_id=$2',[o.appId,o.userId])).rows[0].n;const cashBefore=(await pool.query('SELECT opening_cash::text AS n FROM zook_lighttick_investment_baselines WHERE app_id=$1 AND user_id=$2',[o.appId,o.userId])).rows[0].n;const s=new AccountBackupService(r,['precision-key']);const e=await s.export(o,'precision-export',auth),a=await s.download(o,e.id);assert.equal(a.tables.investment_baselines[0].opening_cash,cashBefore);const p=await s.preview(o,'precision-preflight',a,auth,auth);await s.restore(o,'precision-restore',{preview_id:p.id,mode:'replace',confirmed:true},auth,auth);assert.equal((await pool.query('SELECT payload->>\'custom_number\' AS n FROM zook_lighttick_knowledge WHERE app_id=$1 AND user_id=$2',[o.appId,o.userId])).rows[0].n,before);assert.equal((await pool.query('SELECT opening_cash::text AS n FROM zook_lighttick_investment_baselines WHERE app_id=$1 AND user_id=$2',[o.appId,o.userId])).rows[0].n,cashBefore);}finally{await r.deleteOwnerData(o);await pool.end();}});
test('a later restore cannot reuse an old client version after an intermediate restore removed the entity',async()=>{const pool=new Pool({connectionString:dsn}),r=new PostgresLightTickRepository(pool),o={appId:'lighttick',userId:'user_alice'},auth=async()=>{};try{await r.deleteOwnerData(o);const s=new AccountBackupService(r,['version-floor-key']),emptyExport=await s.export(o,'empty-account-export',auth),empty=await s.download(o,emptyExport.id),tasks=new LightTickTaskService(r);const starter=await new LightTickProgressiveService(r,tasks).createStarter(o,{wish:'版本围栏',timezone:'UTC'});const sourceExport=await s.export(o,'version-source-export',auth),source=await s.download(o,sourceExport.id);const held=await tasks.command(o,starter.recommended.id,1,{action:'start'});const p1=await s.preview(o,'remove-source-preview',empty,auth,auth);await s.restore(o,'remove-source-restore',{preview_id:p1.id,mode:'replace',confirmed:true},auth,auth);assert.equal(await r.getTask(o,held.id),undefined);const p2=await s.preview(o,'restore-source-preview',source,auth,auth);await s.restore(o,'restore-source-restore',{preview_id:p2.id,mode:'replace',confirmed:true},auth,auth);assert.ok((await r.getTask(o,held.id))!.version>held.version);await assert.rejects(tasks.command(o,held.id,held.version,{action:'complete',actualMinutes:1}),{statusCode:409});assert.equal((await r.listExecutionEvents(o)).filter(e=>e.eventType==='task_complete').length,0);}finally{await r.deleteOwnerData(o);await pool.end();}});

test("an account archive predating a reading erasure cannot remove its tombstone", async () => {
  const pool = new Pool({ connectionString: dsn });
  const repository = new PostgresLightTickRepository(pool);
  const owner = { appId: "lighttick" as const, userId: "user_alice" };
  const authorize = async () => {};
  const service = new AccountBackupService(repository, ["tombstone-test-key"]);
  try {
    await repository.deleteOwnerData(owner);
    const backup = await service.export(owner, "before-reading-erasure", authorize);
    const archive = await service.download(owner, backup.id);
    await pool.query(
      "INSERT INTO zook_lighttick_reading_tombstones(app_id,user_id,id,payload) VALUES($1,$2,$3,$4)",
      [owner.appId, owner.userId, "article-erased", { id: "article-erased" }],
    );

    await assert.rejects(service.preview(owner, "preview-erased-reading", archive, authorize, authorize), {
      statusCode: 409,
      code: "LIGHTTICK_BACKUP_REJECTED",
    });
    const active = await pool.query(
      "SELECT id FROM zook_lighttick_reading_tombstones WHERE app_id=$1 AND user_id=$2",
      [owner.appId, owner.userId],
    );
    assert.deepEqual(active.rows, [{ id: "article-erased" }]);
  } finally {
    await repository.deleteOwnerData(owner);
    await pool.end();
  }
});

test("reading source files are copied outside the owner transaction", async () => {
  const pool = new Pool({ connectionString: dsn });
  const repo = new PostgresLightTickRepository(pool);
  const owner = { appId: "lighttick" as const, userId: "backup-file-read-owner" };
  let started!: () => void;
  let release!: () => void;
  const fileStarted = new Promise<void>(resolve => { started = resolve; });
  const releaseFile = new Promise<void>(resolve => { release = resolve; });
  const service = new AccountBackupService(repo, ["test-key"], {
    read: async () => {
      started();
      await releaseFile;
      return "Frozen file.";
    },
    restore: async () => "files/lighttick/frozen.txt",
  });
  let exporting: Promise<unknown> | undefined;
  try {
    await pool.query(
      "INSERT INTO zook_lighttick_learning_work VALUES($1,$2,$3,1,'succeeded',NULL,NOW(),$4)",
      [owner.appId, owner.userId, "backup-file-test", { input: { storage_key: "files/lighttick/frozen.txt" } }],
    );
    exporting = service.export(owner, "backup-file-reading", async () => {});
    await Promise.race([fileStarted, exporting]);
    await Promise.race([
      repo.transaction(owner, async () => {
        await repo.getProfile(owner);
      }),
      new Promise((_, reject) => {
        const deadline = setTimeout(() => reject(Error("Source file read held the owner lock")), 500);
        deadline.unref();
      }),
    ]);
    release();
    await exporting;
  } finally {
    release();
    await exporting?.catch(() => {});
    await repo.deleteOwnerData(owner);
    await pool.end();
  }
});

test("account restore does not rewind the current subscription", async () => {
  const pool = new Pool({ connectionString: dsn });
  const repo = new PostgresLightTickRepository(pool);
  const owner = { appId: "lighttick" as const, userId: "backup-current-plan-owner" };
  const authorize = async () => {};
  const service = new AccountBackupService(repo, ["test-key"]);
  try {
    await pool.query(
      "INSERT INTO zook_lighttick_user_subscriptions(app_id,user_id,plan_id,status,current_period_start,current_period_end) VALUES($1,$2,'basic','active',NOW(),NOW()+interval '1 year')",
      [owner.appId, owner.userId],
    );
    const receipt = await service.export(owner, "export-before-plan-change", authorize);
    const archive = await service.download(owner, receipt.id);
    assert.equal(archive.tables.user_subscriptions, undefined);
    await pool.query("UPDATE zook_lighttick_user_subscriptions SET plan_id='premium' WHERE app_id=$1 AND user_id=$2",
      [owner.appId, owner.userId]);
    const preview = await service.preview(owner, "preview-current-plan", archive, authorize, authorize);
    const body = { preview_id: preview.id, mode: "replace", confirmed: true };
    const results = await Promise.all([
      service.restore(owner, "restore-current-plan", body, authorize, authorize),
      service.restore(owner, "restore-current-plan", body, authorize, authorize),
    ]);
    assert.deepEqual(results[0], results[1]);
    assert.equal((await repo.getUserSubscription(owner))?.planId, "premium");
  } finally {
    await repo.deleteOwnerData(owner);
    await pool.end();
  }
});
