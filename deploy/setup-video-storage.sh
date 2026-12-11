#!/usr/bin/env bash
# Run once in AWS CloudShell in the account that owns career-note-prod.
# Creates only a dedicated private bucket and an object-scoped service user.
set -euo pipefail
umask 077
export AWS_PAGER=''
REGION=ap-northeast-2
OUT="$HOME/mock-interview-video.json"
STATE="$HOME/mock-interview-video-setup-state.json"
if [[ -e "$OUT" || -e "$STATE" ]]; then
  echo 'Setup state already exists. Do not rerun; download the existing output or ask for recovery.' >&2
  exit 1
fi
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
# Confirm this is the account hosting the existing service before any mutation.
IP=$(aws lightsail get-instance --region "$REGION" --instance-name career-note-prod --query instance.publicIpAddress --output text)
[[ "$IP" == '43.200.27.67' ]] || { echo 'Existing server/account check failed. No resources created.' >&2; exit 1; }
SUFFIX=$(python3 -c 'import secrets;print(secrets.token_hex(4))')
BUCKET="mock-interview-video-${ACCOUNT}-${SUFFIX}"
USER="mock-interview-video-${SUFFIX}"
export REGION OUT STATE BUCKET USER
python3 - <<'PY'
import os,json
with open(os.environ['STATE'],'x') as f:
    json.dump({k:os.environ[k] for k in ['REGION','BUCKET','USER']},f)
PY
trap 'echo "Setup stopped. Keep mock-interview-video-setup-state.json for recovery; do not repeatedly rerun." >&2' ERR
aws s3api create-bucket --region "$REGION" --bucket "$BUCKET" --create-bucket-configuration LocationConstraint="$REGION" >/dev/null
aws s3api put-public-access-block --region "$REGION" --bucket "$BUCKET" --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws s3api put-bucket-ownership-controls --region "$REGION" --bucket "$BUCKET" --ownership-controls 'Rules=[{ObjectOwnership=BucketOwnerEnforced}]'
aws s3api put-bucket-encryption --region "$REGION" --bucket "$BUCKET" --server-side-encryption-configuration '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"}}]}'
POLICY=$(python3 - <<'PY'
import os,json
b=os.environ['BUCKET']
print(json.dumps({'Version':'2012-10-17','Statement':[{'Effect':'Deny','Principal':'*','Action':'s3:*','Resource':[f'arn:aws:s3:::{b}',f'arn:aws:s3:::{b}/*'],'Condition':{'Bool':{'aws:SecureTransport':'false'}}}]}))
PY
)
aws s3api put-bucket-policy --region "$REGION" --bucket "$BUCKET" --policy "$POLICY"
aws s3api put-bucket-tagging --region "$REGION" --bucket "$BUCKET" --tagging 'TagSet=[{Key=Project,Value=mock-interview},{Key=Purpose,Value=private-video}]'
aws iam create-user --user-name "$USER" --tags Key=Project,Value=mock-interview >/dev/null
POLICY=$(python3 - <<'PY'
import os,json
print(json.dumps({'Version':'2012-10-17','Statement':[{'Effect':'Allow','Action':['s3:PutObject','s3:GetObject','s3:DeleteObject'],'Resource':'arn:aws:s3:::'+os.environ['BUCKET']+'/interviews/*'}]}))
PY
)
aws iam put-user-policy --user-name "$USER" --policy-name OwnInterviewObjectsOnly --policy-document "$POLICY"
# Never print the generated key to the terminal. Persist only to a private file.
KEYFILE="$HOME/mock-interview-video-key-private.json"
aws iam create-access-key --user-name "$USER" > "$KEYFILE"
export KEYFILE
python3 - <<'PY'
import os,json
key=json.load(open(os.environ['KEYFILE']))['AccessKey']
out={'VIDEO_BUCKET':os.environ['BUCKET'],'VIDEO_REGION':os.environ['REGION'],'VIDEO_ACCESS_KEY_ID':key['AccessKeyId'],'VIDEO_SECRET_ACCESS_KEY':key['SecretAccessKey'],'IAM_USER':os.environ['USER']}
with open(os.environ['OUT'],'x') as f: json.dump(out,f,indent=2)
os.chmod(os.environ['OUT'],0o600)
os.unlink(os.environ['KEYFILE'])
PY
echo 'Ready. Actions > Download file > mock-interview-video.json'
echo 'Save to your PC Downloads folder; do not paste or upload its contents into chat.'
echo 'No video retention expiry is configured. Storage grows until objects are deleted.'
