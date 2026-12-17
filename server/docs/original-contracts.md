# Contract snapshot at 6970f34

Read from routes and successful controller returns before migration. All paths
except chat and auth require the workspace cookie. Management calls operating
on a single bot send apikey, except revoke which takes oldApiKey in JSON.
Non-auth responses use {statusCode,success,message,data}.

| Path under /frontend-api unless absolute | Success | Data |
|---|---:|---|
| POST /bot-api/botResponse | 201 | reply string |
| POST botForm | 201 | key string |
| POST botTest | 201 | CSV rows |
| POST revoke | 200 | key string |
| POST updateBot | 200 | bot document |
| POST addContext | 200 | empty object |
| GET getBot | 200 | bot array without embeddings |
| GET getDashboard | 200 | dashboard document |
| POST addRatings | 200 | empty object |
| GET getRefinedDashboard | 201 | aggregate |
| POST getMFAQs | 201 | representative/count array |

GET auth/config returns googleClientId. GET auth/session and POST auth/login,
auth/register and auth/google return {user:{id,email,username}} with 200.
POST auth/logout clears the cookie with 204. A missing or invalid session
returns 401. The original chat handler uses six recent messages by IP and
bot key. This identity shortcut is explicitly excluded from compatibility.
