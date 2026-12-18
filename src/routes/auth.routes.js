const {Router} = require('express');

const router = Router();

const { checkDuplicateUsernameOrEmail } = require('../middlewares/verifySignUp')
const { soloAdmin, adminOPropio } = require('../middlewares/verifyAdmin')
const { signUp, signIn, changePassword, getUsers, getUserId, updateUser } = require('../controllers/auth.controller')

router.post('/signup', soloAdmin, checkDuplicateUsernameOrEmail, signUp)
router.post('/signin', signIn)
router.post('/change-password/:username', adminOPropio, changePassword)
router.get('/users', soloAdmin, getUsers)
router.get('/users/:id', soloAdmin, getUserId)
router.put('/users/:id', soloAdmin, updateUser)

module.exports = router;