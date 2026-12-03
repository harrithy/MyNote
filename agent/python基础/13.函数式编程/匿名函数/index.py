# 匿名函数

print((lambda x, y: x + y)(1, 2))  # 输出 3

# 匿名函数 lambda x, y: x + y 实际上就是

def add(x, y):
    return x + y

# 关键字 lambda 表示匿名函数，冒号前面的 x, y 表示函数参数，冒号后面的 x + y 表示函数体，返回值就是 x + y 的结果。