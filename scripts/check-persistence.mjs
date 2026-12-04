import {connectDatabase,mongoose,databaseStatus} from '../backend/dist/config/database.js';
import {ProviderUsage,ServiceHealthHistory} from '../backend/dist/models/infrastructure.js';
try{
 await connectDatabase();const status=await databaseStatus();
 if(status.state!=='online')throw new Error(status.message);
 const usage=await ProviderUsage.countDocuments();const health=await ServiceHealthHistory.countDocuments();
 console.log(JSON.stringify({database:status.database,usageRecords:usage,healthRecords:health,persistenceVerified:usage>0&&health>0}));
 if(!usage||!health)process.exitCode=1;
}catch(error){console.log(JSON.stringify({persistenceVerified:false,message:error.message}));process.exitCode=1;}finally{await mongoose.disconnect();}
