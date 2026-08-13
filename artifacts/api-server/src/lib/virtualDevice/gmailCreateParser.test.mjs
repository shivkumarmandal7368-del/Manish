import assert from "node:assert/strict";
import { parseGmailCreateBlock, isFarmerNewTask } from "./gmailCreateParser.ts";

const SAMPLE = `New Task (Registration ID: G60691826)

You will receive from $0.16 to $0.25 for completing this task.

First name: Andrea
Last name: Paredes
Date of birth: August 17, 2006
Email: andreaparedeslq287@gmail.com
Password: axunVtdMKzrF

Be sure to use the specified data, otherwise the account will not be paid.`;

assert.equal(isFarmerNewTask(SAMPLE), true);

const task = parseGmailCreateBlock(SAMPLE, 999);
assert.ok(task, "task should parse");
assert.equal(task.email, "andreaparedeslq287@gmail.com");
assert.equal(task.password, "axunVtdMKzrF");
assert.equal(task.firstName, "Andrea");
assert.equal(task.lastName, "Paredes");
assert.equal(task.dateOfBirth, "August 17, 2006");
assert.equal(task.registrationId, "G60691826");

console.log("gmailCreateParser.test.mjs OK");
