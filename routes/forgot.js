// Legacy Firebase route retired. The main POST /forgot handler owns account reset.
const router=require('express').Router();
router.post('/',(req,res)=>res.redirect(303,'/forgot'));
module.exports=router;
