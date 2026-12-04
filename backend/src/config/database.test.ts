import {describe,it,expect,vi,beforeEach} from 'vitest';
vi.mock('dotenv',()=>({config:()=>({})}));
vi.mock('mongoose',()=>({default:{set:vi.fn(),connect:vi.fn(),connection:{readyState:0,name:'docpulse',db:{admin:()=>({ping:vi.fn().mockResolvedValue({ok:1})})}}}}));
import {env} from './env.js';
import {mongoose,connectDatabase,databaseStatus} from './database.js';
beforeEach(()=>{vi.mocked(mongoose.connect).mockReset();mongoose.connection.readyState=0;});
describe('database configuration and truthful readiness',()=>{
 it('defaults to docpulse when the URI has no database',async()=>{env.MONGODB_URI='mongodb://localhost:27017/';await connectDatabase();expect(mongoose.connect).toHaveBeenCalledWith(env.MONGODB_URI,expect.objectContaining({dbName:'docpulse'}));});
 it('preserves an explicitly named database',async()=>{env.MONGODB_URI='mongodb://localhost:27017/intended';await connectDatabase();expect(vi.mocked(mongoose.connect).mock.calls[0][1]).not.toHaveProperty('dbName');});
 it('does not attempt an invalid URI',async()=>{env.MONGODB_URI='not-a-uri';await connectDatabase();expect(mongoose.connect).not.toHaveBeenCalled();expect((await databaseStatus()).state).not.toBe('online');});
 it('reports actual authentication errors without credentials',async()=>{env.MONGODB_URI='mongodb://user:secret@localhost:27017';vi.mocked(mongoose.connect).mockRejectedValue(Object.assign(new Error('bad auth: secret'),{code:8000,name:'MongoServerError'}));await connectDatabase();const status=await databaseStatus();expect(status.state).toBe('authentication_failed');expect(status.message).not.toContain('secret');});
 it('rejects Atlas template placeholder brackets without connecting or leaking',async()=>{env.MONGODB_URI='mongodb+srv://<someone>:<hunter22>@cluster0.example.mongodb.net/';await connectDatabase();expect(mongoose.connect).not.toHaveBeenCalled();const status=await databaseStatus();expect(status.state).toBe('authentication_failed');expect(status.message).toContain('angle brackets');expect(status.message).not.toContain('hunter22');});
 it('only reports online after connected state and a successful ping',async()=>{env.MONGODB_URI='mongodb://localhost:27017';mongoose.connection.readyState=1;expect((await databaseStatus()).state).toBe('online');mongoose.connection.readyState=0;expect((await databaseStatus()).state).not.toBe('online');});
});
