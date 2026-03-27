import paramiko

def deploy():
    ssh = paramiko.SSHClient()
    ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    print("Connecting to Aliyun...")
    ssh.connect('8.219.112.31', username='root', password='Aa27666839', timeout=10)
    print("Connected.")
    
    commands = [
        "cd /root/FlowMind_MutiLLMAPP",
        "git pull",
        "cd deploy",
        "docker compose build web",
        "docker compose restart web",
        "docker compose restart api-gateway agent-orchestrator"
    ]
    
    cmd = " && ".join(commands)
    print(f"Executing: {cmd}")
    stdin, stdout, stderr = ssh.exec_command(cmd)
    
    # Enable unbuffered output reading
    while True:
        line = stdout.readline()
        if not line:
            break
        print(line, end="")
    
    err = stderr.read().decode()
    if err:
        print("STDERR:", err)
        
    ssh.close()
    print("Deployment finished.")

if __name__ == "__main__":
    deploy()
